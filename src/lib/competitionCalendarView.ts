import { MatchActaRecord, TeamCompetitionConfig } from '@/types/competitions';
import { RivalTeam } from '@/types/rivals';
import { isDummyRivalTeam } from './teamCompetitions';
import { normalizeCompareStr } from './rffmPlayerStatsStore';

export type CalendarMatchStatus = 'disputado' | 'pendiente' | 'suspendido' | 'sin_acta';

export interface CalendarMatchViewItem {
  id: string;
  jornada: number;
  fecha: string;
  hora: string;
  campo: string;
  local: string;
  visitante: string;
  escudoLocal: string;
  escudoVisitante: string;
  golesLocal: number | null;
  golesVisitante: number | null;
  resultadoLabel: string;
  hasScore: boolean;
  status: CalendarMatchStatus;
  statusLabel: string;
  isOurClubMatch: boolean;
  isLocalOurClub: boolean;
  isVisitanteOurClub: boolean;
  codacta: string;
  actaUrl: string;
  sortTimestamp: number;
}

export interface CalendarJornadaOption {
  jornada: number;
  fechaPrincipal: string;
  totalMatches: number;
  disputadosCount: number;
  pendientesCount: number;
  suspendidosCount: number;
  sinActaCount: number;
}

export interface CompetitionCalendarViewModel {
  temporadaId: string;
  competicionId: string;
  grupoId: string;
  temporada: string;
  categoryName: string;
  teamName: string;
  matches: CalendarMatchViewItem[];
  jornadas: CalendarJornadaOption[];
  ourClubMatchesCount: number;
  disputadosCount: number;
  pendientesCount: number;
  suspendidosCount: number;
  sinActaCount: number;
  hasCalendarData: boolean;
}

const GENERIC_CLUB_LABELS = new Set([
  'INFANTIL A',
  'INFANTIL B',
  'INFANTIL C',
  'CADETE A',
  'CADETE B',
  'JUVENIL A',
  'JUVENIL B',
  'ALEVIN A',
  'ALEVIN B',
  'SENIOR A',
  'SENIOR B',
  'SENIOR FEMENINO',
  'PRIMER EQUIPO',
]);

function isClubSideMatch(
  sideName: string,
  sideCode: string | undefined,
  myRivals: RivalTeam[],
  selectedClubTeam: string
): boolean {
  const cleanCode = String(sideCode || '').trim();
  if (cleanCode && myRivals.some((r) => String(r.codequipo || '').trim() === cleanCode)) {
    return true;
  }

  const sideNorm = normalizeCompareStr(sideName);
  if (!sideNorm) return false;

  for (const r of myRivals) {
    const rName = normalizeCompareStr(r.name);
    const rShort = normalizeCompareStr(r.shortName);
    if (
      sideNorm === rName ||
      (rShort && sideNorm === rShort) ||
      (rName.length >= 6 && (sideNorm.includes(rName) || rName.includes(sideNorm)))
    ) {
      return true;
    }
  }

  if (
    /\bAFE\b/.test(sideNorm) ||
    sideNorm.includes('FUNDACION ESCUELA DE FUTBOL AFE') ||
    sideNorm.includes('FUNDACION AFE') ||
    /\bLA POVEDA\b/.test(sideNorm) ||
    sideNorm.includes('UNION DEPORTIVA LA POVEDA')
  ) {
    return true;
  }

  const teamNorm = normalizeCompareStr(selectedClubTeam);
  if (
    teamNorm.length >= 4 &&
    !GENERIC_CLUB_LABELS.has(teamNorm) &&
    sideNorm.includes(teamNorm)
  ) {
    return true;
  }

  return false;
}

export function parseCalendarMatchDateMs(rawFecha?: string, rawHora?: string): number {
  const trimmed = String(rawFecha || '').trim();
  if (!trimmed) return Number.MAX_SAFE_INTEGER;

  let year = 0;
  let month = 0;
  let day = 0;

  const esMatch = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/);
  if (esMatch) {
    day = parseInt(esMatch[1], 10);
    month = parseInt(esMatch[2], 10);
    year = parseInt(esMatch[3], 10);
    if (year < 100) year += 2000;
  } else {
    const isoMatch = trimmed.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
    if (isoMatch) {
      year = parseInt(isoMatch[1], 10);
      month = parseInt(isoMatch[2], 10);
      day = parseInt(isoMatch[3], 10);
    }
  }

  if (!year || !month || !day) {
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed;
  }

  let hours = 0;
  let minutes = 0;
  const timeMatch = String(rawHora || '').trim().match(/^(\d{1,2}):(\d{2})/);
  if (timeMatch) {
    hours = parseInt(timeMatch[1], 10) || 0;
    minutes = parseInt(timeMatch[2], 10) || 0;
  }

  return new Date(year, month - 1, day, hours, minutes, 0, 0).getTime();
}

function hasNumericScore(match: MatchActaRecord): boolean {
  const glRaw = match.golesLocal;
  const gvRaw = match.golesVisitante;
  if (
    glRaw === '' ||
    glRaw === null ||
    glRaw === undefined ||
    gvRaw === '' ||
    gvRaw === null ||
    gvRaw === undefined
  ) {
    return false;
  }
  const gl = Number(glRaw);
  const gv = Number(gvRaw);
  return !Number.isNaN(gl) && !Number.isNaN(gv) && Number.isFinite(gl) && Number.isFinite(gv);
}

function isSuspendedOrPostponedEstado(rawEstado?: string): boolean {
  const norm = normalizeCompareStr(rawEstado);
  if (!norm) return false;
  return (
    norm === 'S' ||
    norm === 'SUS' ||
    norm === 'APL' ||
    norm.includes('SUSPEND') ||
    norm.includes('APLAZ') ||
    norm.includes('CANCEL') ||
    norm.includes('ANULAD') ||
    norm.includes('INCOMPAREC')
  );
}

export function classifyCalendarMatchStatus(
  match: MatchActaRecord,
  options: { maxDisputedJornada: number; referenceDateMs: number }
): { status: CalendarMatchStatus; statusLabel: string } {
  if (isSuspendedOrPostponedEstado(match.estado)) {
    return { status: 'suspendido', statusLabel: 'Suspendido' };
  }

  if (hasNumericScore(match)) {
    return { status: 'disputado', statusLabel: 'Disputado' };
  }

  const codacta = String(match.codacta || '').trim();
  const matchDateMs = parseCalendarMatchDateMs(match.fecha, match.hora);
  const hasKnownDate = matchDateMs < Number.MAX_SAFE_INTEGER;
  const endOfTodayMs = (() => {
    const d = new Date(options.referenceDateMs);
    d.setHours(23, 59, 59, 999);
    return d.getTime();
  })();
  const isPastDate = hasKnownDate && matchDateMs <= endOfTodayMs;
  const isPastRound = options.maxDisputedJornada > 0 && match.jornada <= options.maxDisputedJornada;

  if (match.disputado || ((isPastDate || isPastRound) && !codacta) || (isPastDate && isPastRound)) {
    return { status: 'sin_acta', statusLabel: 'Sin acta disponible' };
  }

  return { status: 'pendiente', statusLabel: 'Pendiente' };
}

export function buildCompetitionCalendarViewModel(
  selectedClubTeam: string,
  config?: TeamCompetitionConfig | null,
  referenceDate: Date = new Date()
): CompetitionCalendarViewModel {
  const rawMatches = Array.isArray(config?.matches) ? config!.matches! : [];
  const validMatches = rawMatches.filter((m) => {
    if (!m) return false;
    const localDummy = isDummyRivalTeam({ name: m.local, codequipo: m.codEquipoLocal });
    const visitDummy = isDummyRivalTeam({ name: m.visitante, codequipo: m.codEquipoVisitante });
    return !localDummy && !visitDummy && Boolean(String(m.local || '').trim() || String(m.visitante || '').trim());
  });

  const maxDisputedJornada = Math.max(
    0,
    ...(config?.jornadasDisputadas || []),
    ...validMatches.filter((m) => m.disputado || hasNumericScore(m)).map((m) => Number(m.jornada) || 0)
  );

  const myRivals = (config?.rivals || []).filter((r) => r.isMyTeam && !isDummyRivalTeam(r));
  const referenceDateMs = referenceDate.getTime();

  const items: CalendarMatchViewItem[] = validMatches.map((m, idx) => {
    const scored = hasNumericScore(m);
    const gl = scored ? Number(m.golesLocal) : null;
    const gv = scored ? Number(m.golesVisitante) : null;
    const { status, statusLabel } = classifyCalendarMatchStatus(m, {
      maxDisputedJornada,
      referenceDateMs,
    });

    const isLocalOurClub = isClubSideMatch(m.local, m.codEquipoLocal, myRivals, selectedClubTeam);
    const isVisitanteOurClub = isClubSideMatch(
      m.visitante,
      m.codEquipoVisitante,
      myRivals,
      selectedClubTeam
    );

    const codacta = String(m.codacta || '').trim();
    const actaUrl =
      String(m.actaUrl || '').trim() ||
      (codacta ? `https://www.rffm.es/acta-partido/${encodeURIComponent(codacta)}` : '');

    return {
      id: m.id || `cal-${m.jornada}-${codacta || idx}`,
      jornada: Number(m.jornada) || 0,
      fecha: String(m.fecha || '').trim(),
      hora: String(m.hora || '').trim(),
      campo: String(m.campo || '').trim(),
      local: String(m.local || '').trim(),
      visitante: String(m.visitante || '').trim(),
      escudoLocal: String(m.escudoLocal || '').trim(),
      escudoVisitante: String(m.escudoVisitante || '').trim(),
      golesLocal: gl,
      golesVisitante: gv,
      resultadoLabel: scored ? `${gl} - ${gv}` : 'VS',
      hasScore: scored,
      status,
      statusLabel,
      isOurClubMatch: isLocalOurClub || isVisitanteOurClub,
      isLocalOurClub,
      isVisitanteOurClub,
      codacta,
      actaUrl,
      sortTimestamp: parseCalendarMatchDateMs(m.fecha, m.hora),
    };
  });

  // Cronológico por jornada ascendente, luego fecha/hora ascendente, y nombre local
  items.sort((a, b) => {
    if (a.jornada !== b.jornada) return a.jornada - b.jornada;
    if (a.sortTimestamp !== b.sortTimestamp) return a.sortTimestamp - b.sortTimestamp;
    return a.local.localeCompare(b.local, 'es');
  });

  const byJornada = new Map<number, CalendarMatchViewItem[]>();
  for (const item of items) {
    if (item.jornada <= 0) continue;
    const list = byJornada.get(item.jornada) || [];
    list.push(item);
    byJornada.set(item.jornada, list);
  }

  const jornadas: CalendarJornadaOption[] = Array.from(byJornada.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([jornada, list]) => {
      const dated = list.find((m) => Boolean(m.fecha));
      return {
        jornada,
        fechaPrincipal: dated?.fecha || '',
        totalMatches: list.length,
        disputadosCount: list.filter((m) => m.status === 'disputado').length,
        pendientesCount: list.filter((m) => m.status === 'pendiente').length,
        suspendidosCount: list.filter((m) => m.status === 'suspendido').length,
        sinActaCount: list.filter((m) => m.status === 'sin_acta').length,
      };
    });

  return {
    temporadaId: String(config?.temporadaId || '').trim(),
    competicionId: String(config?.competicionId || '').trim(),
    grupoId: String(config?.grupoId || '').trim(),
    temporada: String(config?.temporada || '').trim(),
    categoryName: String(config?.categoryName || '').trim(),
    teamName: selectedClubTeam || String(config?.teamName || '').trim(),
    matches: items,
    jornadas,
    ourClubMatchesCount: items.filter((m) => m.isOurClubMatch).length,
    disputadosCount: items.filter((m) => m.status === 'disputado').length,
    pendientesCount: items.filter((m) => m.status === 'pendiente').length,
    suspendidosCount: items.filter((m) => m.status === 'suspendido').length,
    sinActaCount: items.filter((m) => m.status === 'sin_acta').length,
    hasCalendarData: items.length > 0,
  };
}
