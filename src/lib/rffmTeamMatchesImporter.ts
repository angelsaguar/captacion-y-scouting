import type { MatchActaRecord, TeamCompetitionConfig } from '@/types/competitions';
import type { RivalTeam } from '@/types/rivals';
import {
  isMatchMarkedDeleted,
  sanitizeFirestoreId,
} from './firestoreMatches';
import {
  isDummyRivalTeam,
  isSeniorFemeninoTeam,
} from './teamCompetitions';

export const SENIOR_FEMENINO_RFFM_TARGET = {
  clubTeamName: 'SENIOR FEMENINO',
  rffmTeamName: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
  codequipo: '24214439',
  temporadaId: '22',
  competicionId: '27786100',
  grupoId: '27786685',
  appStartRffmJornada: 15,
} as const;

export interface RffmMatchMeta {
  source: 'rffm_calendar';
  temporadaId: string;
  competicionId: string;
  grupoId: string;
  jornada: number;
  appJornada?: number;
  codacta: string;
  rffmKey: string;
  localTeamName: string;
  visitanteTeamName: string;
  ourRffmTeamName: string;
  escudoLocal: string;
  escudoVisitante: string;
  campo: string;
  updatedFromRffmMs?: number;
  manualEditedFields?: string[];
}

export interface ImportedTeamMatchRecord {
  id: string;
  team: string;
  rival: string;
  fecha: string;
  hora: string;
  tipo: 'Local' | 'Visitante';
  competicion: 'Liga' | 'Copa' | 'Amistoso';
  estado: 'Programado' | 'Finalizado';
  goles_favor?: number;
  goles_contra?: number;
  acta?: string;
  convocatoria?: string[];
  hora_citacion?: string;
  lugar?: string;
  equipacion?: string;
  observaciones?: string;
  mensaje_motivacional?: string;
  feedback_post_partido?: any;
  _updatedAtMs?: number;
  estadisticas?: Record<string, any> & {
    rffm_meta?: RffmMatchMeta;
  };
}

export interface ReconcileOfficialMatchesResult<T = ImportedTeamMatchRecord> {
  nextMatches: T[];
  addedCount: number;
  updatedCount: number;
  changedMatches: T[];
  hasChanges: boolean;
}

function normalizeTeamCompare(value?: string | null): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[.'’`"]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeRivalCompareKey(value?: string | null): string {
  return normalizeTeamCompare(value)
    .replace(/\b(CD|AD|FC|UD|CF|SAD)\b/g, '')
    .replace(/[^A-Z0-9]/g, '');
}

function slugToken(value?: string | null, maxLen = 28): string {
  const slug = normalizeTeamCompare(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (slug || 'eq').slice(0, maxLen);
}

export function normalizeRffmDateToIso(rawFecha?: string | null): string {
  const raw = String(rawFecha || '').trim();
  if (!raw) return 'Pendiente';

  const isoMatch = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

  const esMatch = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (esMatch) {
    const [, d, m, y] = esMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

  return raw.slice(0, 20);
}

export function formatMatchDateDisplay(rawFecha?: string | null): string {
  const raw = String(rawFecha || '').trim();
  if (!raw || raw.toLowerCase() === 'pendiente') return 'Fecha pendiente';

  const isoMatch = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${d.padStart(2, '0')}/${m.padStart(2, '0')}/${y}`;
  }

  const esMatch = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (esMatch) {
    const [, d, m, y] = esMatch;
    return `${d.padStart(2, '0')}/${m.padStart(2, '0')}/${y}`;
  }

  return raw;
}

export function isOfficialSeniorFemeninoScope(
  teamName: string,
  config?: Partial<TeamCompetitionConfig> | null
): boolean {
  if (!isSeniorFemeninoTeam(teamName) || !config) return false;
  const compId = String(config.competicionId || '').trim();
  const grupoId = String(config.grupoId || '').trim();
  const tempId = String(config.temporadaId || SENIOR_FEMENINO_RFFM_TARGET.temporadaId).trim();
  return (
    tempId === SENIOR_FEMENINO_RFFM_TARGET.temporadaId &&
    compId === SENIOR_FEMENINO_RFFM_TARGET.competicionId &&
    grupoId === SENIOR_FEMENINO_RFFM_TARGET.grupoId
  );
}

/**
 * Maps the official RFFM round number to our internal presentation round number.
 * For SENIOR FEMENINO (temporada 22, competicion 27786100, grupo 27786685),
 * the team joined the app after RFFM round 14, so:
 *   RFFM J15 -> App J1, RFFM J16 -> App J2, ..., RFFM J30 -> App J16.
 * Rounds prior to J15 return null (not mapped to <= 0).
 * For any other team or competition, returns the original round unchanged.
 */
export function resolveAppDisplayJornada(
  rffmJornada?: number | null,
  scope?: {
    teamName?: string;
    temporadaId?: string;
    competicionId?: string;
    grupoId?: string;
  }
): number | null {
  const num = Number(rffmJornada);
  if (!Number.isFinite(num) || num <= 0) return null;

  if (scope?.teamName && !isOfficialSeniorFemeninoScope(scope.teamName, scope)) {
    return num;
  }
  if (
    !scope?.teamName &&
    (scope?.competicionId || scope?.grupoId || scope?.temporadaId)
  ) {
    const tempId = String(scope.temporadaId || SENIOR_FEMENINO_RFFM_TARGET.temporadaId).trim();
    const compId = String(scope.competicionId || '').trim();
    const grupoId = String(scope.grupoId || '').trim();
    if (
      tempId !== SENIOR_FEMENINO_RFFM_TARGET.temporadaId ||
      compId !== SENIOR_FEMENINO_RFFM_TARGET.competicionId ||
      grupoId !== SENIOR_FEMENINO_RFFM_TARGET.grupoId
    ) {
      return num;
    }
  }

  const start = SENIOR_FEMENINO_RFFM_TARGET.appStartRffmJornada;
  if (num < start) return null;
  return num - (start - 1);
}

export interface ResolvedOfficialMatchScore {
  homeGoals: number;
  awayGoals: number;
  source: 'match_record' | 'rffm_calendar';
}

function parseStrictGoalCount(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 0 || num > 99) return null;
  return num;
}

/**
 * Resolves the real final score (homeGoals - awayGoals) for an imported match
 * using stored match goals if present, or matching against the official RFFM calendar
 * records in IndexedDB without ever inventing 0-0 for unplayed/missing results.
 */
export function resolveOfficialMatchScore(
  match: {
    tipo?: string;
    estado?: string;
    goles_favor?: number | null;
    goles_contra?: number | null;
    estadisticas?: { rffm_meta?: Partial<RffmMatchMeta> };
  } | null | undefined,
  calendarMatches?: MatchActaRecord[] | null
): ResolvedOfficialMatchScore | null {
  if (!match) return null;

  const gf = parseStrictGoalCount(match.goles_favor);
  const gc = parseStrictGoalCount(match.goles_contra);
  if (gf !== null && gc !== null) {
    const isLocal = match.tipo !== 'Visitante';
    return {
      homeGoals: isLocal ? gf : gc,
      awayGoals: isLocal ? gc : gf,
      source: 'match_record',
    };
  }

  const rffmMeta = match.estadisticas?.rffm_meta;
  if (!rffmMeta || !Array.isArray(calendarMatches) || calendarMatches.length === 0) {
    return null;
  }

  const targetCodacta = String(rffmMeta.codacta || '').trim();
  const targetJornada = Number(rffmMeta.jornada || 0);
  const targetLocal = normalizeTeamCompare(rffmMeta.localTeamName);
  const targetVisit = normalizeTeamCompare(rffmMeta.visitanteTeamName);

  const calMatch = calendarMatches.find((cm) => {
    if (!cm) return false;
    const cmCodacta = String(cm.codacta || '').trim();
    if (targetCodacta && cmCodacta && cmCodacta === targetCodacta) {
      return true;
    }
    if (targetJornada > 0 && Number(cm.jornada) === targetJornada) {
      const cmLocal = normalizeTeamCompare(cm.local);
      const cmVisit = normalizeTeamCompare(cm.visitante);
      if (targetLocal && targetVisit && cmLocal === targetLocal && cmVisit === targetVisit) {
        return true;
      }
    }
    return false;
  });

  if (!calMatch) return null;
  if (calMatch.disputado === false) return null;

  const homeGoals = parseStrictGoalCount(calMatch.golesLocal);
  const awayGoals = parseStrictGoalCount(calMatch.golesVisitante);
  if (homeGoals === null || awayGoals === null) return null;

  return {
    homeGoals,
    awayGoals,
    source: 'rffm_calendar',
  };
}

function isRayoVallecanoBName(rawName?: string | null): boolean {
  const norm = normalizeTeamCompare(rawName);
  if (!norm) return false;
  return (
    norm === normalizeTeamCompare(SENIOR_FEMENINO_RFFM_TARGET.rffmTeamName) ||
    (norm.includes('RAYO VALLECANO') && /\bB\b/.test(norm))
  );
}

function resolveTargetRffmTeam(
  teamName: string,
  config: TeamCompetitionConfig
): { codequipo: string; name: string; crestUrl: string } | null {
  if (!isOfficialSeniorFemeninoScope(teamName, config)) {
    return null;
  }

  const rivals = Array.isArray(config.rivals) ? config.rivals : [];
  const matchedRival =
    rivals.find((r) => String(r.codequipo || '').trim() === SENIOR_FEMENINO_RFFM_TARGET.codequipo) ||
    rivals.find((r) => isRayoVallecanoBName(r.name)) ||
    rivals.find((r) => r.isMyTeam && !isDummyRivalTeam(r));

  return {
    codequipo: String(matchedRival?.codequipo || SENIOR_FEMENINO_RFFM_TARGET.codequipo).trim(),
    name: String(matchedRival?.name || SENIOR_FEMENINO_RFFM_TARGET.rffmTeamName).trim(),
    crestUrl: String(matchedRival?.crestUrl || '').trim(),
  };
}

function doesCalendarMatchInvolveTarget(
  m: MatchActaRecord,
  target: { codequipo: string; name: string }
): 'Local' | 'Visitante' | null {
  if (!m) return null;
  if (
    isDummyRivalTeam({ name: m.local, codequipo: m.codEquipoLocal }) ||
    isDummyRivalTeam({ name: m.visitante, codequipo: m.codEquipoVisitante })
  ) {
    return null;
  }

  const localCode = String(m.codEquipoLocal || '').trim();
  const visitCode = String(m.codEquipoVisitante || '').trim();
  if (target.codequipo) {
    if (localCode && localCode === target.codequipo) return 'Local';
    if (visitCode && visitCode === target.codequipo) return 'Visitante';
  }

  const targetNorm = normalizeTeamCompare(target.name);
  const localNorm = normalizeTeamCompare(m.local);
  const visitNorm = normalizeTeamCompare(m.visitante);

  if (localNorm && (localNorm === targetNorm || isRayoVallecanoBName(m.local))) {
    return 'Local';
  }
  if (visitNorm && (visitNorm === targetNorm || isRayoVallecanoBName(m.visitante))) {
    return 'Visitante';
  }

  return null;
}

function resolveCrestFromConfig(
  rawEscudo: string | undefined,
  codequipo: string | undefined,
  teamName: string,
  config: TeamCompetitionConfig
): string {
  const direct = String(rawEscudo || '').trim();
  if (direct) return direct;
  const rivals = Array.isArray(config.rivals) ? config.rivals : [];
  const cleanCode = String(codequipo || '').trim();
  const normName = normalizeTeamCompare(teamName);
  const found =
    (cleanCode && rivals.find((r) => String(r.codequipo || '').trim() === cleanCode)) ||
    (normName && rivals.find((r) => normalizeTeamCompare(r.name) === normName));
  return String(found?.crestUrl || '').trim();
}

export function buildRffmStableMatchIdentifiers(
  m: MatchActaRecord,
  scope: { temporadaId: string; competicionId: string; grupoId: string }
): { id: string; rffmKey: string } {
  const codacta = String(m.codacta || '').trim();
  const prefix = `rffm-${scope.temporadaId}-${scope.competicionId}-${scope.grupoId}`;
  if (codacta) {
    return {
      id: sanitizeFirestoreId(`${prefix}-acta-${codacta}`),
      rffmKey: `${scope.temporadaId}:${scope.competicionId}:${scope.grupoId}:acta:${codacta}`,
    };
  }

  const jornada = Number(m.jornada) || 0;
  const fechaIso = normalizeRffmDateToIso(m.fecha);
  const localSlug = slugToken(m.codEquipoLocal || m.local, 24);
  const visitSlug = slugToken(m.codEquipoVisitante || m.visitante, 24);

  return {
    id: sanitizeFirestoreId(`${prefix}-j${jornada}-${localSlug}-${visitSlug}`),
    rffmKey: `${scope.temporadaId}:${scope.competicionId}:${scope.grupoId}:j${jornada}:${fechaIso}:${localSlug}:${visitSlug}`,
  };
}

export function extractOfficialLeagueMatchesForTeam(
  teamName: string,
  competitionConfig: TeamCompetitionConfig | null | undefined
): ImportedTeamMatchRecord[] {
  if (!competitionConfig || !Array.isArray(competitionConfig.matches) || competitionConfig.matches.length === 0) {
    return [];
  }

  const target = resolveTargetRffmTeam(teamName, competitionConfig);
  if (!target) return [];

  const scope = {
    temporadaId: String(competitionConfig.temporadaId || SENIOR_FEMENINO_RFFM_TARGET.temporadaId).trim(),
    competicionId: String(competitionConfig.competicionId || '').trim(),
    grupoId: String(competitionConfig.grupoId || '').trim(),
  };

  const dedupById = new Map<string, ImportedTeamMatchRecord>();

  for (const calMatch of competitionConfig.matches) {
    const tipo = doesCalendarMatchInvolveTarget(calMatch, target);
    if (!tipo) continue;

    const jornada = Number(calMatch.jornada) || 0;
    const localName = String(calMatch.local || '').trim() || 'Pendiente';
    const visitName = String(calMatch.visitante || '').trim() || 'Pendiente';
    const rivalName = (tipo === 'Local' ? visitName : localName).slice(0, 120);
    const fechaIso = normalizeRffmDateToIso(calMatch.fecha);
    const hora = String(calMatch.hora || '').trim().slice(0, 20);
    const campo = String(calMatch.campo || '').trim().slice(0, 200);
    const codacta = String(calMatch.codacta || '').trim();
    const { id, rffmKey } = buildRffmStableMatchIdentifiers(calMatch, scope);

    const escudoLocal = resolveCrestFromConfig(
      calMatch.escudoLocal,
      calMatch.codEquipoLocal,
      localName,
      competitionConfig
    );
    const escudoVisitante = resolveCrestFromConfig(
      calMatch.escudoVisitante,
      calMatch.codEquipoVisitante,
      visitName,
      competitionConfig
    );

    const appJornada = resolveAppDisplayJornada(jornada, {
      teamName,
      temporadaId: scope.temporadaId,
      competicionId: scope.competicionId,
      grupoId: scope.grupoId,
    });

    const record: ImportedTeamMatchRecord = {
      id,
      team: teamName,
      rival: rivalName,
      fecha: fechaIso,
      hora,
      tipo,
      competicion: 'Liga',
      estado: 'Programado',
      ...(campo ? { lugar: campo } : {}),
      estadisticas: {
        ...(campo ? { lugar: campo } : {}),
        rffm_meta: {
          source: 'rffm_calendar',
          temporadaId: scope.temporadaId,
          competicionId: scope.competicionId,
          grupoId: scope.grupoId,
          jornada,
          ...(appJornada !== null ? { appJornada } : {}),
          codacta,
          rffmKey,
          localTeamName: localName,
          visitanteTeamName: visitName,
          ourRffmTeamName: tipo === 'Local' ? localName : visitName,
          escudoLocal,
          escudoVisitante,
          campo,
        },
      },
    };

    if (!dedupById.has(id)) {
      dedupById.set(id, record);
    }
  }

  return Array.from(dedupById.values()).sort((a, b) => {
    const jA = Number(a.estadisticas?.rffm_meta?.jornada || 0);
    const jB = Number(b.estadisticas?.rffm_meta?.jornada || 0);
    if (jA !== jB) return jA - jB;
    return String(a.fecha || '').localeCompare(String(b.fecha || ''));
  });
}

function areRffmMetaEqual(a?: RffmMatchMeta | null, b?: RffmMatchMeta | null): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.source === b.source &&
    a.temporadaId === b.temporadaId &&
    a.competicionId === b.competicionId &&
    a.grupoId === b.grupoId &&
    a.jornada === b.jornada &&
    (a.appJornada ?? null) === (b.appJornada ?? null) &&
    a.codacta === b.codacta &&
    a.rffmKey === b.rffmKey &&
    a.localTeamName === b.localTeamName &&
    a.visitanteTeamName === b.visitanteTeamName &&
    a.ourRffmTeamName === b.ourRffmTeamName &&
    a.escudoLocal === b.escudoLocal &&
    a.escudoVisitante === b.escudoVisitante &&
    a.campo === b.campo &&
    JSON.stringify(a.manualEditedFields || []) === JSON.stringify(b.manualEditedFields || [])
  );
}

export function reconcileOfficialLeagueMatchesFromCalendar<T extends Record<string, any>>(params: {
  teamName: string;
  competitionConfig: TeamCompetitionConfig | null | undefined;
  existingMatches: T[];
  deletedIds?: Set<string>;
  nowMs?: number;
}): ReconcileOfficialMatchesResult<T> {
  const { teamName, competitionConfig, existingMatches, deletedIds, nowMs = Date.now() } = params;
  const candidates = extractOfficialLeagueMatchesForTeam(teamName, competitionConfig);

  if (candidates.length === 0) {
    return {
      nextMatches: existingMatches,
      addedCount: 0,
      updatedCount: 0,
      changedMatches: [],
      hasChanges: false,
    };
  }

  const nextList: T[] = existingMatches.map((m) => m);
  const changedMatches: T[] = [];
  let addedCount = 0;
  let updatedCount = 0;

  const findExistingIndex = (candidate: ImportedTeamMatchRecord): number => {
    const candMeta = candidate.estadisticas?.rffm_meta;
    const candRivalKey = normalizeRivalCompareKey(candidate.rival);

    return nextList.findIndex((existing) => {
      if (!existing) return false;
      const exId = sanitizeFirestoreId(String(existing.id || ''));
      if (exId === candidate.id) return true;

      const exMeta: RffmMatchMeta | undefined = existing.estadisticas?.rffm_meta;
      if (exMeta && candMeta) {
        if (exMeta.rffmKey && exMeta.rffmKey === candMeta.rffmKey) return true;
        if (
          exMeta.codacta &&
          candMeta.codacta &&
          exMeta.codacta === candMeta.codacta &&
          exMeta.competicionId === candMeta.competicionId
        ) {
          return true;
        }
      }

      if (
        String(existing.competicion || 'Liga') === 'Liga' &&
        candidate.fecha !== 'Pendiente' &&
        String(existing.fecha || '').trim() === candidate.fecha &&
        String(existing.tipo || '') === candidate.tipo &&
        candRivalKey &&
        normalizeRivalCompareKey(existing.rival) === candRivalKey
      ) {
        return true;
      }

      return false;
    });
  };

  for (const candidate of candidates) {
    if (isMatchMarkedDeleted(candidate, deletedIds)) {
      continue;
    }

    const idx = findExistingIndex(candidate);
    if (idx === -1) {
      const created = {
        ...candidate,
        _updatedAtMs: nowMs,
        estadisticas: {
          ...(candidate.estadisticas || {}),
          rffm_meta: {
            ...(candidate.estadisticas?.rffm_meta as RffmMatchMeta),
            updatedFromRffmMs: nowMs,
          },
        },
      } as unknown as T;
      nextList.push(created);
      changedMatches.push(created);
      addedCount += 1;
      continue;
    }

    const existing = nextList[idx];
    const exStats = existing.estadisticas || {};
    const exMeta: RffmMatchMeta | undefined = exStats.rffm_meta;
    const candMeta = candidate.estadisticas?.rffm_meta as RffmMatchMeta;
    const manualFields = new Set(
      Array.isArray(exMeta?.manualEditedFields) ? exMeta.manualEditedFields : []
    );

    const nextFecha = manualFields.has('fecha')
      ? String(existing.fecha || 'Pendiente')
      : candidate.fecha && candidate.fecha !== 'Pendiente'
      ? candidate.fecha
      : String(existing.fecha || 'Pendiente');
    const nextHora = manualFields.has('hora')
      ? String(existing.hora || '')
      : candidate.hora !== ''
      ? candidate.hora
      : String(existing.hora || '');
    const nextRival = manualFields.has('rival')
      ? String(existing.rival || candidate.rival)
      : candidate.rival || String(existing.rival || '');
    const nextTipo = manualFields.has('tipo')
      ? ((existing.tipo as 'Local' | 'Visitante') || candidate.tipo)
      : candidate.tipo || (existing.tipo as 'Local' | 'Visitante');
    const nextLugar = manualFields.has('lugar')
      ? String(existing.lugar || exStats.lugar || '')
      : String(existing.lugar || exStats.lugar || '').trim() || candidate.lugar || '';

    const fechaChanged = String(existing.fecha || '') !== nextFecha;
    const horaChanged = String(existing.hora || '') !== nextHora;
    const rivalChanged = String(existing.rival || '') !== nextRival;
    const tipoChanged = String(existing.tipo || '') !== nextTipo;
    const lugarBackfilled =
      !manualFields.has('lugar') &&
      !String(existing.lugar || exStats.lugar || '').trim() &&
      Boolean(nextLugar);
    const mergedCandMeta: RffmMatchMeta = {
      ...candMeta,
      ...(manualFields.size > 0
        ? { manualEditedFields: Array.from(manualFields) }
        : {}),
    };
    const metaChanged = !areRffmMetaEqual(exMeta, mergedCandMeta);

    if (
      !fechaChanged &&
      !horaChanged &&
      !rivalChanged &&
      !tipoChanged &&
      !lugarBackfilled &&
      !metaChanged
    ) {
      continue;
    }

    // Preserve ALL technical/manual data (convocatoria, estado, scores, acta, feedback, stats, etc.)
    const updated = {
      ...existing,
      rival: nextRival,
      fecha: nextFecha,
      hora: nextHora,
      tipo: nextTipo,
      ...(nextLugar ? { lugar: nextLugar } : {}),
      _updatedAtMs: nowMs,
      estadisticas: {
        ...exStats,
        ...(nextLugar && !String(exStats.lugar || '').trim() && !manualFields.has('lugar')
          ? { lugar: nextLugar }
          : {}),
        rffm_meta: {
          ...mergedCandMeta,
          updatedFromRffmMs: nowMs,
        },
      },
    } as unknown as T;

    nextList[idx] = updated;
    changedMatches.push(updated);
    updatedCount += 1;
  }

  return {
    nextMatches: nextList,
    addedCount,
    updatedCount,
    changedMatches,
    hasChanges: addedCount > 0 || updatedCount > 0,
  };
}
