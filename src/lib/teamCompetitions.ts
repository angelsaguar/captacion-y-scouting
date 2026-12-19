import { CLUB_TEAMS } from '@/types';
import { RIVAL_TEAMS } from '@/data/rivalStatsData';
import { RivalTeam } from '@/types/rivals';
import { TeamCompetitionConfig } from '@/types/competitions';
import { resolveCompetitionMatchDuration } from './matchDuration';

const STORAGE_KEY = 'club_teams_competition_configs_v2';
export const COMPETITION_UPDATED_EVENT = 'club_competition_config_updated';

export function isDummyRivalTeam(team: Partial<RivalTeam> | null | undefined): boolean {
  if (!team) return true;
  const code = String(team.codequipo ?? '').trim();
  if (code === '-1') return true;
  const upperName = String(team.name || '').trim().toUpperCase();
  const upperShort = String(team.shortName || '').trim().toUpperCase();
  return (
    upperName.includes('EQUIPO FUERA') ||
    upperName.includes('NO ASIGNADO') ||
    upperName === 'DESCANSA' ||
    upperShort.includes('EQUIPO FUERA') ||
    upperShort.includes('NO ASIGNADO')
  );
}

export const SENIOR_FEMENINO_DEFAULT_URL =
  'https://www.rffm.es/competicion/calendario?temporada=22&competicion=27786100&grupo=27786685&jornada=12&tipojuego=1';

export function isInfantilGrupo50Team(teamName: string): boolean {
  return String(teamName || '').trim().toUpperCase() === 'INFANTIL B';
}

export function isSeniorFemeninoTeam(teamName: string): boolean {
  return String(teamName || '').trim().toUpperCase() === 'SENIOR FEMENINO';
}

export function hasConfiguredCompetition(config?: Partial<TeamCompetitionConfig> | null): boolean {
  if (!config) return false;
  const hasComp = Boolean(String(config.competicionId || '').trim() && String(config.grupoId || '').trim());
  const hasRivals = Array.isArray(config.rivals) && config.rivals.some((r) => !isDummyRivalTeam(r));
  return hasComp || hasRivals;
}

function isLegacyGrupo50Placeholder(teamName: string, cfg: any): boolean {
  if (!cfg || typeof cfg !== 'object' || isInfantilGrupo50Team(teamName)) return false;
  const isGrupo50Ids =
    String(cfg.competicionId || '').trim() === '26738324' &&
    String(cfg.grupoId || '').trim() === '27306559';
  if (!isGrupo50Ids) return false;
  const notes = String(cfg.notes || '');
  return !cfg.lastSync && (!notes || notes.startsWith('Configuración inicial cargada con el Grupo 50'));
}

function isUnconfiguredPlaceholder(cfg: any): boolean {
  if (!cfg || typeof cfg !== 'object') return true;
  const hasComp = Boolean(String(cfg.competicionId || '').trim() || String(cfg.grupoId || '').trim());
  const hasUrl = Boolean(String(cfg.urlCalendario || '').trim());
  const hasRivals = Array.isArray(cfg.rivals) && cfg.rivals.some((r: any) => !isDummyRivalTeam(r));
  const wasManuallyReset = String(cfg.notes || '').includes('restablecida manualmente');
  return !hasComp && !hasUrl && !hasRivals && !cfg.lastSync && !wasManuallyReset;
}

// Default baseline:
// - INFANTIL B defaults to Segunda Infantil - Grupo 50 (70 min).
// - SENIOR FEMENINO defaults to Tercera Federación Femenina - Grupo 7 (27786100 / 27786685, 90 min).
// - Every other club team starts isolated and unconfigured until linked to its own RFFM calendar.
export function createDefaultConfigForTeam(teamName: string): TeamCompetitionConfig {
  const cleanTeam = String(teamName || '').trim().toUpperCase();

  if (isInfantilGrupo50Team(cleanTeam)) {
    const rivals: RivalTeam[] = RIVAL_TEAMS.map(r => {
      if (r.isMyTeam) {
        return {
          ...r,
          name: `S.A.D. FUNDACION ESCUELA DE FUTBOL AFE (${cleanTeam})`,
          shortName: `Fundación AFE (${cleanTeam})`,
          isMyTeam: true
        };
      }
      return { ...r };
    });

    const categoryName = 'Segunda Infantil - Grupo 50';
    const resolvedDuration = resolveCompetitionMatchDuration({
      categoryName,
      teamName,
      temporadaId: '22',
      competicionId: '26738324',
      temporada: '2026-2027'
    });

    return {
      teamName,
      categoryName,
      temporada: '2026-2027',
      temporadaId: '22',
      competicionId: '26738324',
      grupoId: '27306559',
      matchDurationMinutes: resolvedDuration.totalMinutes,
      halfDurationMinutes: resolvedDuration.halfMinutes,
      durationSource: resolvedDuration.source === 'competition_config' ? 'competition_config' : 'category_default',
      federationName: 'Real Federación de Fútbol de Madrid (RFFM)',
      urlCalendario: 'https://www.rffm.es/competicion/calendario?temporada=22&competicion=26738324&grupo=27306559',
      urlClasificacion: 'https://www.rffm.es/competicion/clasificaciones?temporada=22&competicion=26738324&grupo=27306559',
      urlActas: 'https://www.rffm.es/competiciones/acta',
      rivals,
      matches: [],
      jornadasDisputadas: [],
      notes: 'Configuración inicial cargada con el Grupo 50 de Segunda Infantil.',
      updatedAt: ''
    };
  }

  if (isSeniorFemeninoTeam(cleanTeam)) {
    const categoryName = 'Tercera Federación Femenina - Grupo 7';
    const resolvedDuration = resolveCompetitionMatchDuration({
      matchDurationMinutes: 90,
      categoryName,
      teamName,
      temporadaId: '22',
      competicionId: '27786100',
      temporada: '2026-2027'
    });

    return {
      teamName,
      categoryName,
      temporada: '2026-2027',
      temporadaId: '22',
      competicionId: '27786100',
      grupoId: '27786685',
      matchDurationMinutes: resolvedDuration.totalMinutes,
      halfDurationMinutes: resolvedDuration.halfMinutes,
      durationSource: 'competition_config',
      federationName: 'Real Federación de Fútbol de Madrid (RFFM)',
      urlCalendario: SENIOR_FEMENINO_DEFAULT_URL,
      urlClasificacion: 'https://www.rffm.es/competicion/clasificaciones?temporada=22&competicion=27786100&grupo=27786685&tipojuego=1',
      urlActas: 'https://www.rffm.es/competiciones/acta',
      rivals: [],
      matches: [],
      jornadasDisputadas: [],
      notes: 'Configuración oficial vinculada a Tercera Federación Femenina - Grupo 7.',
      updatedAt: ''
    };
  }

  const resolvedDuration = resolveCompetitionMatchDuration({
    teamName,
    temporadaId: '22',
    temporada: '2026-2027'
  });

  return {
    teamName,
    categoryName: `${cleanTeam || 'Equipo'} • Sin competición RFFM vinculada`,
    temporada: '2026-2027',
    temporadaId: '22',
    competicionId: '',
    grupoId: '',
    matchDurationMinutes: resolvedDuration.totalMinutes,
    halfDurationMinutes: resolvedDuration.halfMinutes,
    durationSource: 'category_default',
    federationName: 'Real Federación de Fútbol de Madrid (RFFM)',
    urlCalendario: '',
    urlClasificacion: '',
    urlActas: 'https://www.rffm.es/competiciones/acta',
    rivals: [],
    matches: [],
    jornadasDisputadas: [],
    notes: `Configuración independiente para ${teamName}. Pega la URL oficial del calendario RFFM de su competición.`,
    updatedAt: ''
  };
}

export function getAllTeamCompetitionConfigs(): Record<string, TeamCompetitionConfig> {
  const result: Record<string, TeamCompetitionConfig> = {};
  
  // Initialize clean isolated defaults for every team in CLUB_TEAMS
  CLUB_TEAMS.forEach(team => {
    result[team] = createDefaultConfigForTeam(team);
  });

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      Object.keys(parsed).forEach(team => {
        if (
          parsed[team] &&
          !isLegacyGrupo50Placeholder(team, parsed[team]) &&
          !isUnconfiguredPlaceholder(parsed[team])
        ) {
          const defaultCfg = result[team] || createDefaultConfigForTeam(team);
          const parsedRivals = Array.isArray(parsed[team].rivals)
            ? (parsed[team].rivals as RivalTeam[])
            : defaultCfg.rivals;
          const mergedCandidate: TeamCompetitionConfig = {
            ...defaultCfg,
            ...parsed[team],
            rivals: parsedRivals.filter((r) => !isDummyRivalTeam(r)),
          };
          const resolved = resolveCompetitionMatchDuration({
            matchDurationMinutes:
              mergedCandidate.durationSource === 'competition_config'
                ? mergedCandidate.matchDurationMinutes
                : undefined,
            categoryName: mergedCandidate.categoryName,
            teamName: mergedCandidate.teamName || team,
            competicionId: mergedCandidate.competicionId,
            temporadaId: mergedCandidate.temporadaId,
            temporada: mergedCandidate.temporada,
          });
          result[team] = {
            ...mergedCandidate,
            matchDurationMinutes: resolved.totalMinutes,
            halfDurationMinutes: resolved.halfMinutes,
            durationSource:
              mergedCandidate.durationSource === 'competition_config'
                ? 'competition_config'
                : resolved.source === 'competition_config'
                  ? 'competition_config'
                  : 'category_default',
          };
        }
      });
    }
  } catch (err) {
    console.error('Error reading team competition configs:', err);
  }

  return result;
}

export function getTeamCompetitionConfig(teamName: string): TeamCompetitionConfig {
  const all = getAllTeamCompetitionConfigs();
  if (all[teamName]) {
    return all[teamName];
  }
  return createDefaultConfigForTeam(teamName);
}

export function saveTeamCompetitionConfig(
  config: TeamCompetitionConfig,
  options?: { skipCloudPush?: boolean }
): void {
  const all = getAllTeamCompetitionConfigs();
  all[config.teamName] = {
    ...config,
    rivals: (config.rivals || []).filter((r) => !isDummyRivalTeam(r)),
    updatedAt: new Date().toISOString()
  };

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch (err) {
    console.error('Error saving team competition config:', err);
  }

  // Notify active listeners and persist immediately to Firestore if signed in (unless batched)
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(COMPETITION_UPDATED_EVENT, { 
      detail: { teamName: config.teamName } 
    }));
    if (!options?.skipCloudPush) {
      import('./clubAccessAndSync')
        .then((m) => m.pushTeamCompetitionsToCloudBestEffort(all))
        .catch(() => {});
    }
  }
}

export function getTeamRivals(teamName: string): RivalTeam[] {
  const config = getTeamCompetitionConfig(teamName);
  if (config.rivals && config.rivals.length > 0) {
    return config.rivals.filter((r) => !isDummyRivalTeam(r));
  }
  if (isInfantilGrupo50Team(teamName) && config.competicionId === '26738324') {
    return RIVAL_TEAMS;
  }
  return [];
}

export function resetTeamCompetitionConfig(teamName: string): TeamCompetitionConfig {
  const fresh = createDefaultConfigForTeam(teamName);
  saveTeamCompetitionConfig(fresh);
  return fresh;
}

export function resetAllTeamCompetitionConfigs(): Record<string, TeamCompetitionConfig> {
  const result: Record<string, TeamCompetitionConfig> = {};
  CLUB_TEAMS.forEach(team => {
    result[team] = createDefaultConfigForTeam(team);
  });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(result));
  } catch (err) {}

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(COMPETITION_UPDATED_EVENT, { 
      detail: { all: true } 
    }));
  }
  return result;
}

export async function extractAndSyncFromCalendarUrl(
  teamName: string, 
  calendarUrl: string
): Promise<TeamCompetitionConfig> {
  const cleanUrl = calendarUrl.trim();
  if (!cleanUrl) {
    throw new Error('Debes indicar la URL del calendario de la Federación (RFFM).');
  }

  const { getAuthBearerHeaders } = await import('./clubAccessAndSync');
  const headers = await getAuthBearerHeaders({ 'Content-Type': 'application/json' });

  const response = await fetch('/api/rffm/extract-calendar', {
    method: 'POST',
    headers,
    body: JSON.stringify({ calendarUrl: cleanUrl, teamName })
  });

  if (!response.ok) {
    const rawText = await response.text().catch(() => '');
    let errorData: any = {};
    try {
      errorData = rawText ? JSON.parse(rawText) : {};
    } catch {
      errorData = {};
    }
    if (errorData.error) {
      throw new Error(errorData.error);
    }
    if (response.status === 404) {
      throw new Error('No se encontró el servicio de extracción RFFM (404). Recarga la aplicación o verifica la URL.');
    }
    throw new Error(`Error del servidor federativo (${response.status}).`);
  }

  const data = await response.json();
  if (!data.ok || !data.rivals || data.rivals.length === 0) {
    throw new Error('No se pudieron extraer rivales válidos desde el calendario especificado.');
  }

  const current = getTeamCompetitionConfig(teamName);
  const nextCategory = data.categoryName || current.categoryName;
  const nextTempId = data.temporadaId || '22';
  const nextCompId = data.competicionId || '';
  const isSameCompSeason =
    current.competicionId === nextCompId &&
    (current.temporadaId || '') === nextTempId &&
    current.durationSource === 'competition_config' &&
    typeof current.matchDurationMinutes === 'number';
  const resolvedDuration = resolveCompetitionMatchDuration({
    matchDurationMinutes: isSameCompSeason ? current.matchDurationMinutes : undefined,
    categoryName: nextCategory,
    teamName,
    temporadaId: nextTempId,
    competicionId: nextCompId,
    temporada: data.temporada || current.temporada
  });

  const sanitizedRivals = (data.rivals as RivalTeam[]).filter((r) => !isDummyRivalTeam(r));

  const updated: TeamCompetitionConfig = {
    ...current,
    teamName,
    categoryName: nextCategory,
    temporada: data.temporada || current.temporada || '2026-2027',
    temporadaId: nextTempId,
    competicionId: nextCompId,
    grupoId: data.grupoId || '',
    matchDurationMinutes: resolvedDuration.totalMinutes,
    halfDurationMinutes: resolvedDuration.halfMinutes,
    durationSource: isSameCompSeason ? 'competition_config' : (resolvedDuration.source === 'competition_config' ? 'competition_config' : 'category_default'),
    federationName: data.federationName || 'Real Federación de Fútbol de Madrid (RFFM)',
    urlCalendario: cleanUrl,
    urlClasificacion: data.urlClasificacion || current.urlClasificacion,
    urlActas: data.urlActas || 'https://www.rffm.es/competiciones/acta',
    rivals: sanitizedRivals,
    matches: data.matches || [],
    jornadasDisputadas: data.jornadasDisputadas || [],
    lastSync: data.lastSync || new Date().toISOString(),
    notes: `Extraído automáticamente del calendario oficial: ${data.categoryName} (${sanitizedRivals.length} equipos, ${data.matches?.length || 0} partidos con actas).`,
    updatedAt: new Date().toISOString()
  };

  saveTeamCompetitionConfig(updated);
  return updated;
}

export function normalizeScopeSlug(value?: string): string {
  const normalized = String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return normalized || 'default';
}

export function isLegacyGrupo50Scope(
  clubTeam?: string,
  competicionId?: string,
  grupoId?: string
): boolean {
  if (!isInfantilGrupo50Team(clubTeam || '')) return false;
  const comp = String(competicionId || '').trim();
  const grupo = String(grupoId || '').trim();
  const compMatches = !comp || comp === '26738324';
  const grupoMatches = !grupo || grupo === '27306559';
  return compMatches && grupoMatches;
}

export function getTechnicalReportStorageKey(
  clubTeam?: string,
  competicionId?: string,
  grupoId?: string,
  rivalId?: string
): string {
  return `technical_report_v2_${normalizeScopeSlug(clubTeam)}_${normalizeScopeSlug(
    competicionId || 'custom'
  )}_${normalizeScopeSlug(grupoId || 'default')}_${normalizeScopeSlug(rivalId)}`;
}

export function getLegacyGrupo50ReportKey(rivalId: string): string {
  return `technical_report_g50_${rivalId}`;
}

export function getTacticalSimulationStorageKey(
  clubTeam?: string,
  competicionId?: string,
  grupoId?: string,
  rivalId?: string
): string {
  return `tactical_simulation_v2_${normalizeScopeSlug(clubTeam)}_${normalizeScopeSlug(
    competicionId || 'custom'
  )}_${normalizeScopeSlug(grupoId || 'default')}_${normalizeScopeSlug(rivalId)}`;
}

export function getLegacyGrupo50SimulationKey(rivalId: string): string {
  return `tactical_simulation_${rivalId}`;
}

export function getScopedMatchPlanId(
  prefix: 'plan' | 'sim',
  clubTeam?: string,
  competicionId?: string,
  grupoId?: string,
  rivalId?: string
): string {
  if (isLegacyGrupo50Scope(clubTeam, competicionId, grupoId)) {
    return `${prefix}-infantil-b-${rivalId || 'unknown'}`;
  }
  return `${prefix}-${normalizeScopeSlug(clubTeam)}-${normalizeScopeSlug(
    competicionId || 'custom'
  )}-${normalizeScopeSlug(grupoId || 'default')}-${normalizeScopeSlug(rivalId)}`;
}

export function readScopedTechnicalReport<T = any>(
  clubTeam?: string,
  competicionId?: string,
  grupoId?: string,
  rivalId?: string
): T | null {
  if (!rivalId || typeof localStorage === 'undefined') return null;
  const scopedKey = getTechnicalReportStorageKey(clubTeam, competicionId, grupoId, rivalId);
  try {
    const raw = localStorage.getItem(scopedKey);
    if (raw) return JSON.parse(raw) as T;
  } catch {
    // Ignore malformed JSON
  }

  if (isLegacyGrupo50Scope(clubTeam, competicionId, grupoId)) {
    try {
      const legacyRaw = localStorage.getItem(getLegacyGrupo50ReportKey(rivalId));
      if (legacyRaw) return JSON.parse(legacyRaw) as T;
    } catch {
      // Ignore malformed JSON
    }
  }

  return null;
}

export function writeScopedTechnicalReport<T = any>(
  clubTeam: string | undefined,
  competicionId: string | undefined,
  grupoId: string | undefined,
  rivalId: string,
  payload: T
): string {
  const scopedKey = getTechnicalReportStorageKey(clubTeam, competicionId, grupoId, rivalId);
  const serialized = JSON.stringify(payload);
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(scopedKey, serialized);
    if (isLegacyGrupo50Scope(clubTeam, competicionId, grupoId)) {
      localStorage.setItem(getLegacyGrupo50ReportKey(rivalId), serialized);
    }
  }
  return scopedKey;
}

export function readScopedTacticalSimulation<T = any>(
  clubTeam?: string,
  competicionId?: string,
  grupoId?: string,
  rivalId?: string
): T | null {
  if (!rivalId || typeof localStorage === 'undefined') return null;
  const scopedKey = getTacticalSimulationStorageKey(clubTeam, competicionId, grupoId, rivalId);
  try {
    const raw = localStorage.getItem(scopedKey);
    if (raw) return JSON.parse(raw) as T;
  } catch {
    // Ignore malformed JSON
  }

  if (isLegacyGrupo50Scope(clubTeam, competicionId, grupoId)) {
    try {
      const legacyRaw = localStorage.getItem(getLegacyGrupo50SimulationKey(rivalId));
      if (legacyRaw) return JSON.parse(legacyRaw) as T;
    } catch {
      // Ignore malformed JSON
    }
  }

  return null;
}

export function writeScopedTacticalSimulation<T = any>(
  clubTeam: string | undefined,
  competicionId: string | undefined,
  grupoId: string | undefined,
  rivalId: string,
  payload: T
): string {
  const scopedKey = getTacticalSimulationStorageKey(clubTeam, competicionId, grupoId, rivalId);
  const serialized = JSON.stringify(payload);
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(scopedKey, serialized);
    if (isLegacyGrupo50Scope(clubTeam, competicionId, grupoId)) {
      localStorage.setItem(getLegacyGrupo50SimulationKey(rivalId), serialized);
    }
  }
  return scopedKey;
}
