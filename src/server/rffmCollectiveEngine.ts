import type {
  ActaCardRecord,
  ActaGoalRecord,
  ActaSubstitutionRecord,
  DetailedActa,
  RivalActaSummary,
} from '../types/actas';
import {
  defaultFetchRffmGameByCodacta,
  parseMinuteStrict,
  type RffmRawActaGame,
} from './rffmPlayerStats.ts';
import { resolveServerMatchDuration } from './rffmDuration.ts';

const RFFM_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface ParsedRffmParams {
  temporada: string;
  competicion: string;
  grupo: string;
  tipojuego: string;
  jornada: string;
}

export function normalizeSeasonParam(rawSeason: string): string {
  const s = (rawSeason || '').trim();
  if (!s) return '22';
  if (/^\d{1,3}$/.test(s)) return s;
  if (s.includes('2026') && s.includes('2027')) return '22';
  if (s.includes('2025') && s.includes('2026')) return '21';
  if (s.includes('2024') && s.includes('2025')) return '20';
  if (s.includes('2023') && s.includes('2024')) return '19';
  return s;
}

export function parseRffmUrlParams(input: {
  calendarUrl?: string;
  temporada?: string;
  competicion?: string;
  grupo?: string;
  tipojuego?: string;
  jornada?: string;
}): ParsedRffmParams {
  let rawUrl = (input.calendarUrl || '').toString().trim().replace(/&amp;/gi, '&');
  try {
    if (/%3D|%26/i.test(rawUrl)) {
      rawUrl = decodeURIComponent(rawUrl);
    }
  } catch {
    // Keep original if malformed encoding
  }

  let temporada = (input.temporada || '').toString().trim();
  let competicion = (input.competicion || '').toString().trim();
  let grupo = (input.grupo || '').toString().trim();
  let tipojuego = (input.tipojuego || '').toString().trim();
  let jornada = (input.jornada || '').toString().trim();

  if (rawUrl) {
    const urlCandidates = rawUrl.match(/https?:\/\/[^\s]+/gi) || [rawUrl];
    for (const candidate of urlCandidates) {
      try {
        const parsed = new URL(candidate.startsWith('http') ? candidate : `https://${candidate}`);
        const lowerParams = new Map<string, string>();
        parsed.searchParams.forEach((val, key) => {
          lowerParams.set(key.toLowerCase(), val.trim());
        });

        temporada =
          lowerParams.get('temporada') ||
          lowerParams.get('cod_temporada') ||
          lowerParams.get('codtemporada') ||
          temporada;

        competicion =
          lowerParams.get('competicion') ||
          lowerParams.get('cod_competicion') ||
          lowerParams.get('codcompeticion') ||
          competicion;

        grupo =
          lowerParams.get('grupo') ||
          lowerParams.get('cod_grupo') ||
          lowerParams.get('codgrupo') ||
          grupo;

        tipojuego =
          lowerParams.get('tipojuego') ||
          lowerParams.get('tipo_juego') ||
          lowerParams.get('cod_tipo_juego') ||
          lowerParams.get('codtipojuego') ||
          tipojuego;

        jornada =
          lowerParams.get('jornada') ||
          lowerParams.get('cod_jornada') ||
          lowerParams.get('codjornada') ||
          jornada;

        if (competicion && grupo) break;
      } catch {
        // Fallback to regex matching below
      }
    }

    if (!temporada) {
      const tMatch = rawUrl.match(/(?:temporada|cod_temporada|codtemporada)=([^&#\s]+)/i);
      if (tMatch) temporada = tMatch[1];
    }
    if (!competicion) {
      const cMatch = rawUrl.match(/(?:competicion|cod_competicion|codcompeticion)=(\d+)/i);
      if (cMatch) competicion = cMatch[1];
    }
    if (!grupo) {
      const gMatch = rawUrl.match(/(?:grupo|cod_grupo|codgrupo)=(\d+)/i);
      if (gMatch) grupo = gMatch[1];
    }
    if (!tipojuego) {
      const tjMatch = rawUrl.match(/(?:tipojuego|tipo_juego|codtipojuego|cod_tipo_juego)=(\d+)/i);
      if (tjMatch) tipojuego = tjMatch[1];
    }
    if (!jornada) {
      const jMatch = rawUrl.match(/(?:jornada|cod_jornada|codjornada)=(\d+)/i);
      if (jMatch) jornada = jMatch[1];
    }
  }

  return {
    temporada: normalizeSeasonParam(temporada),
    competicion,
    grupo,
    tipojuego: tipojuego || '1',
    jornada: jornada || '',
  };
}

function extractNextData(html: string): any | null {
  const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

async function fetchRffmPageProps(url: string): Promise<any | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(url, { headers: RFFM_HEADERS, signal: controller.signal });
    if (!resp.ok) return null;
    const html = await resp.text();
    const json = extractNextData(html);
    return json?.props?.pageProps || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parseSpanishDate(dateStr?: string): Date | null {
  if (!dateStr) return null;
  const m = dateStr.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (!m) return null;
  const d = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10) - 1;
  const y = parseInt(m[3], 10);
  if (isNaN(d) || isNaN(mo) || isNaN(y)) return null;
  return new Date(y, mo, d, 23, 59, 59);
}

export function isDummyRffmTeam(codequipo: unknown, name: unknown): boolean {
  const code = String(codequipo ?? '').trim();
  if (code === '-1') return true;
  const upper = String(name ?? '').trim().toUpperCase();
  return (
    !upper ||
    upper.includes('EQUIPO FUERA') ||
    upper.includes('NO ASIGNADO') ||
    upper === 'DESCANSA' ||
    upper === 'SIN RIVAL'
  );
}

const GENERIC_CATEGORY_LABELS = new Set([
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

export function isOurClubTeamName(rawName: string, targetTeamName?: string): boolean {
  const upper = (rawName || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  if (!upper) return false;

  if (/\bAFE\b/.test(upper)) return true;
  if (upper.includes('FUNDACION ESCUELA DE FUTBOL AFE') || upper.includes('FUNDACION AFE')) return true;
  if (/\bLA POVEDA\b/.test(upper) || upper.includes('UNION DEPORTIVA LA POVEDA')) return true;

  if (targetTeamName) {
    const cleanTarget = targetTeamName
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
    if (cleanTarget.length >= 4 && !GENERIC_CATEGORY_LABELS.has(cleanTarget) && upper.includes(cleanTarget)) {
      return true;
    }
  }
  return false;
}

export function cleanTeamShortName(rawName: string): string {
  let short = (rawName || '')
    .trim()
    .toUpperCase()
    .replace(/^C\.D\.\s*/i, '')
    .replace(/^S\.A\.D\.\s*/i, '')
    .replace(/^A\.D\.\s*/i, '')
    .replace(/^E\.F\.\s*/i, '')
    .replace(/^CLUB\s*/i, '')
    .replace(/^ASOCIACION\s*/i, '')
    .replace(/^SECCION\s+DEPORTIVA\s+DEL\s*/i, 'S.D. Del ')
    .replace(/^ESCUELA\s+DE\s+FUTBOL\s*/i, 'E.F. ')
    .trim();

  if (short.length > 22) {
    short = short.substring(0, 22).trim();
  }
  return short || rawName;
}

function prefixRffmImg(img?: string): string {
  if (!img) return '';
  return img.startsWith('http') ? img : `https://appweb.rffm.es${img}`;
}

function seasonLabelFromId(temporada: string, explicitLabel?: string): string {
  if (explicitLabel && explicitLabel.trim()) return explicitLabel.trim();
  if (temporada === '22') return '2026-2027';
  if (temporada === '21') return '2025-2026';
  if (temporada === '20') return '2024-2025';
  return '2026-2027';
}

export async function fetchClasificacionData(params: {
  temporada?: string;
  competicion?: string;
  grupo?: string;
  jornada?: string;
  tipojuego?: string;
}) {
  const temporada = normalizeSeasonParam(params.temporada || '22');
  const competicion = params.competicion || '26738324';
  const grupo = params.grupo || '27306559';
  const tipojuego = params.tipojuego || '1';
  const jornadaQuery = params.jornada ? `&jornada=${params.jornada}` : '';

  const targetUrl = `https://www.rffm.es/competicion/clasificaciones?temporada=${temporada}&competicion=${competicion}&grupo=${grupo}${jornadaQuery}&tipojuego=${tipojuego}`;
  const pageProps = await fetchRffmPageProps(targetUrl);
  if (!pageProps) {
    throw new Error('No se pudieron obtener los datos de clasificación de la RFFM.');
  }
  return pageProps.standings || {};
}

export async function fetchResultadosData(params: {
  temporada?: string;
  competicion?: string;
  grupo?: string;
  jornada?: string;
  tipojuego?: string;
}) {
  const temporada = normalizeSeasonParam(params.temporada || '22');
  const competicion = params.competicion || '26738324';
  const grupo = params.grupo || '27306559';
  const tipojuego = params.tipojuego || '1';
  const jornadaQuery = params.jornada ? `&jornada=${params.jornada}` : '';

  const targetUrl = `https://www.rffm.es/competicion/resultados-y-jornadas?temporada=${temporada}&competicion=${competicion}&grupo=${grupo}${jornadaQuery}&tipojuego=${tipojuego}`;
  const pageProps = await fetchRffmPageProps(targetUrl);
  if (!pageProps) {
    throw new Error('No se pudieron obtener los datos de resultados de la RFFM.');
  }
  return pageProps.results || {};
}

export async function fetchSingleActaDetail(codacta: string) {
  const game = await defaultFetchRffmGameByCodacta(codacta);
  if (!game) {
    throw new Error('No se pudo leer el acta arbitral de la RFFM.');
  }
  return game;
}

export async function extractCalendarData(input: {
  calendarUrl?: string;
  temporada?: string;
  competicion?: string;
  grupo?: string;
  tipojuego?: string;
  teamName?: string;
}) {
  const parsed = parseRffmUrlParams(input);
  const { temporada, competicion, grupo } = parsed;
  let tipojuego = parsed.tipojuego;
  const targetTeamName = (input.teamName || '').toString().trim();

  if (!competicion || !grupo) {
    const err: any = new Error(
      "No se pudieron identificar los parámetros de 'competicion' y 'grupo' en la URL proporcionada. Asegúrate de pegar la URL completa del calendario o resultados de la RFFM (ej. https://www.rffm.es/competicion/calendario?temporada=22&competicion=26738324&grupo=27306559)."
    );
    err.statusCode = 400;
    throw err;
  }

  const fetchPairForType = async (tj: string) => {
    const clasifUrl = `https://www.rffm.es/competicion/clasificaciones?temporada=${temporada}&competicion=${competicion}&grupo=${grupo}&tipojuego=${tj}`;
    const calUrl = `https://www.rffm.es/competicion/calendario?temporada=${temporada}&competicion=${competicion}&grupo=${grupo}&tipojuego=${tj}`;
    const resUrl = `https://www.rffm.es/competicion/resultados-y-jornadas?temporada=${temporada}&competicion=${competicion}&grupo=${grupo}&tipojuego=${tj}`;
    const [clasifProps, calProps, activeResProps] = await Promise.all([
      fetchRffmPageProps(clasifUrl),
      fetchRffmPageProps(calUrl),
      fetchRffmPageProps(resUrl),
    ]);
    const st = clasifProps?.standings || null;
    const cal = calProps?.calendar || null;
    const activeRes = activeResProps?.results || null;
    const hasStandings = !!(st && (st.clasificacion?.length > 0 || st.competicion));
    const hasCalendar = !!(cal && (cal.rounds?.length > 0 || cal.competicion));
    const hasActiveRes = !!(
      activeRes &&
      (activeRes.partidos?.length > 0 || activeRes.listado_jornadas?.length > 0 || activeRes.nombre_competicion)
    );
    return { tj, st, cal, activeRes, hasStandings, hasCalendar, hasActiveRes };
  };

  let primary = await fetchPairForType(tipojuego);
  if (!primary.hasStandings && !primary.hasCalendar && !primary.hasActiveRes) {
    const fallbacks = ['1', '2', '3'].filter((t) => t !== tipojuego);
    const fallbackResults = await Promise.all(fallbacks.map(fetchPairForType));
    const winner = fallbackResults.find((r) => r.hasStandings || r.hasCalendar || r.hasActiveRes);
    if (winner) {
      primary = winner;
      tipojuego = winner.tj;
    }
  }

  const standings = primary.hasStandings ? primary.st : null;
  const calendar = primary.hasCalendar ? primary.cal : null;
  const resultsPageData = primary.hasActiveRes ? primary.activeRes : null;

  if (!standings && !calendar && !resultsPageData) {
    const err: any = new Error(
      'No se pudo leer la información de la Federación para esta URL. Verifica que el enlace corresponda a una competición oficial de la RFFM.'
    );
    err.statusCode = 502;
    throw err;
  }

  const compName = (
    standings?.competicion ||
    calendar?.competicion ||
    resultsPageData?.nombre_competicion ||
    resultsPageData?.competicion ||
    'Competición Federada'
  ).trim();
  const grupoName = (
    standings?.grupo ||
    calendar?.grupo ||
    resultsPageData?.nombre_grupo ||
    resultsPageData?.grupo ||
    `Grupo ${grupo}`
  ).trim();
  const categoryName = `${compName} - ${grupoName}`;

  const rawTeams = (standings?.clasificacion || []).filter(
    (t: any) => !isDummyRffmTeam(t.codequipo, t.nombre)
  );
  let rivals = rawTeams.map((t: any, idx: number) => {
    const rawName = (t.nombre || `Equipo ${idx + 1}`).trim().toUpperCase();
    return {
      id: `rffm-team-${t.codequipo || idx + 1}`,
      codequipo: t.codequipo,
      name: rawName,
      shortName: cleanTeamShortName(rawName),
      crestUrl: prefixRffmImg(t.url_img),
      position: parseInt(t.posicion, 10) || idx + 1,
      points: parseInt(t.puntos, 10) || 0,
      matchesPlayed: parseInt(t.jugados, 10) || 0,
      won: parseInt(t.ganados, 10) || 0,
      drawn: parseInt(t.empatados, 10) || 0,
      lost: parseInt(t.perdidos, 10) || 0,
      goalsFor: parseInt(t.goles_a_favor, 10) || 0,
      goalsAgainst: parseInt(t.goles_en_contra, 10) || 0,
      isMyTeam: isOurClubTeamName(rawName, targetTeamName),
    };
  });

  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);

function isValidScoreValue(raw: unknown): boolean {
  if (raw === null || raw === undefined) return false;
  const str = String(raw).trim();
  if (!str) return false;
  return Number.isFinite(Number(str));
}

  const activeResJornada = parseInt(resultsPageData?.jornada || '0', 10) || 0;
  const maxStandingsJugados = rawTeams.reduce(
    (max: number, t: any) => Math.max(max, parseInt(t.jugados, 10) || 0),
    0
  );
  const latestTargetJornada = Math.max(activeResJornada, maxStandingsJugados);

  const resultsByJornada = new Map<number, any[]>();
  if (activeResJornada > 0 && Array.isArray(resultsPageData?.partidos)) {
    resultsByJornada.set(activeResJornada, resultsPageData.partidos);
  }

  if (calendar?.rounds?.length > 0 && latestTargetJornada > 0) {
    const missingJornadas: number[] = [];
    for (const round of calendar.rounds) {
      const jNum = parseInt(round.codjornada, 10);
      if (isNaN(jNum) || jNum <= 0 || jNum > latestTargetJornada) continue;
      if (resultsByJornada.has(jNum)) continue;
      const eqs = round.equipos || [];
      const hasAnyScore = eqs.some(
        (p: any) => isValidScoreValue(p.goles_casa) || isValidScoreValue(p.goles_visitante)
      );
      if (!hasAnyScore) {
        missingJornadas.push(jNum);
      }
    }
    if (missingJornadas.length > 0) {
      const extraRes = await Promise.all(
        missingJornadas.slice(-6).map(async (jNum) => {
          const rProps = await fetchRffmPageProps(
            `https://www.rffm.es/competicion/resultados-y-jornadas?temporada=${temporada}&competicion=${competicion}&grupo=${grupo}&jornada=${jNum}&tipojuego=${tipojuego}`
          );
          return { jNum, partidos: rProps?.results?.partidos || [] };
        })
      );
      extraRes.forEach(({ jNum, partidos }) => {
        if (Array.isArray(partidos) && partidos.length > 0) {
          resultsByJornada.set(jNum, partidos);
        }
      });
    }
  }

  let allMatches: any[] = [];
  const disputedSet = new Set<number>();

  if (calendar?.rounds?.length > 0) {
    for (const round of calendar.rounds) {
      const jNum = parseInt(round.codjornada, 10);
      if (isNaN(jNum)) continue;
      const roundDate = parseSpanishDate(round.jornada);
      const roundDateStrMatch = String(round.jornada || '').match(/(\d{1,2}[-/]\d{1,2}[-/]\d{4})/);
      const roundDateStr = roundDateStrMatch ? roundDateStrMatch[1] : '';
      const liveRoundPartidos = resultsByJornada.get(jNum) || [];

      const roundMatches = (round.equipos || [])
        .filter(
          (p: any) =>
            !isDummyRffmTeam(p.codigo_equipo_local, p.equipo_local) &&
            !isDummyRffmTeam(p.codigo_equipo_visitante, p.equipo_visitante)
        )
        .map((p: any) => {
          const calLocal = (p.equipo_local || '').trim().toUpperCase();
          const calVisit = (p.equipo_visitante || '').trim().toUpperCase();
          const liveMatch = liveRoundPartidos.find(
            (lp: any) =>
              (p.codacta && lp.codacta && String(lp.codacta) === String(p.codacta)) ||
              ((lp.Nombre_equipo_local || '').trim().toUpperCase() === calLocal &&
                (lp.Nombre_equipo_visitante || '').trim().toUpperCase() === calVisit)
          );

          const rawGl = isValidScoreValue(p.goles_casa)
            ? p.goles_casa
            : isValidScoreValue(liveMatch?.Goles_casa)
              ? liveMatch.Goles_casa
              : '';
          const rawGv = isValidScoreValue(p.goles_visitante)
            ? p.goles_visitante
            : isValidScoreValue(liveMatch?.Goles_visitante)
              ? liveMatch.Goles_visitante
              : '';

          const hasScore = isValidScoreValue(rawGl) && isValidScoreValue(rawGv);
          const matchDate = parseSpanishDate(liveMatch?.fecha || p.fecha || roundDateStr) || roundDate;
          const isPastOrPlayed =
            hasScore ||
            liveMatch?.acta_cerrada === '1' ||
            jNum <= latestTargetJornada ||
            (matchDate !== null && matchDate <= todayEnd);

          const codacta = p.codacta || liveMatch?.codacta || '';
          return {
            id: `acta-${codacta || `${jNum}-${p.codigo_equipo_local}-${p.codigo_equipo_visitante}`}`,
            jornada: jNum,
            fecha: liveMatch?.fecha || p.fecha || roundDateStr || '',
            hora: liveMatch?.hora || p.hora || '',
            campo: liveMatch?.campojuego || p.campo || '',
            codigoCampo: liveMatch?.codigo_campo || p.codigo_campo || '',
            arbitro: liveMatch?.arbitro || '',
            local: p.equipo_local || liveMatch?.Nombre_equipo_local || '',
            visitante: p.equipo_visitante || liveMatch?.Nombre_equipo_visitante || '',
            codEquipoLocal: p.codigo_equipo_local || liveMatch?.CodEquipo_local || '',
            codEquipoVisitante: p.codigo_equipo_visitante || liveMatch?.CodEquipo_visitante || '',
            escudoLocal: prefixRffmImg(p.escudo_equipo_local || liveMatch?.url_img_local),
            escudoVisitante: prefixRffmImg(p.escudo_equipo_visitante || liveMatch?.url_img_visitante),
            golesLocal: hasScore ? rawGl : '',
            golesVisitante: hasScore ? rawGv : '',
            codacta,
            actaUrl: codacta ? `https://www.rffm.es/acta-partido/${codacta}` : '',
            actaOficialUrl: codacta
              ? `https://appweb.rffm.es/pnfg/NPcd/NFG_CmpActa1?cod_primaria=1000122&CodActa=${codacta}`
              : '',
            estado: liveMatch?.estado || '1',
            disputado: hasScore || liveMatch?.acta_cerrada === '1',
            _isPastOrPlayed: isPastOrPlayed,
          };
        });

      if (roundMatches.length > 0) {
        if (roundMatches.some((m: any) => m._isPastOrPlayed)) {
          disputedSet.add(jNum);
        }
        allMatches.push(...roundMatches);
      }
    }
  } else if (resultsPageData) {
    let allJornadaNumbers: number[] = [];
    const jDateMap = new Map<number, string>();
    const list = resultsPageData?.listado_jornadas?.[0]?.jornadas || [];
    if (list.length > 0) {
      for (const jItem of list) {
        const jCod = parseInt(jItem.codjornada, 10);
        if (!isNaN(jCod) && jCod > 0) {
          allJornadaNumbers.push(jCod);
          if (jItem.fecha_jornada) {
            jDateMap.set(jCod, String(jItem.fecha_jornada));
          }
        }
      }
      if (allJornadaNumbers.length === 0 && list[0]?.codjornada) {
        allJornadaNumbers = [parseInt(list[0].codjornada, 10) || 1];
      }
    } else {
      allJornadaNumbers =
        latestTargetJornada > 0 ? Array.from({ length: latestTargetJornada }, (_, i) => i + 1) : [1];
    }

    const fetchedBatches: any[] = [];
    for (let i = 0; i < allJornadaNumbers.length; i += 8) {
      const slice = allJornadaNumbers.slice(i, i + 8);
      const batch = await Promise.all(
        slice.map(async (jNum) => {
          const cachedPartidos = resultsByJornada.get(jNum);
          const partidos =
            cachedPartidos ||
            (
              await fetchRffmPageProps(
                `https://www.rffm.es/competicion/resultados-y-jornadas?temporada=${temporada}&competicion=${competicion}&grupo=${grupo}&jornada=${jNum}&tipojuego=${tipojuego}`
              )
            )?.results?.partidos ||
            [];
          return partidos
            .filter(
              (p: any) =>
                !isDummyRffmTeam(p.CodEquipo_local, p.Nombre_equipo_local) &&
                !isDummyRffmTeam(p.CodEquipo_visitante, p.Nombre_equipo_visitante)
            )
            .map((p: any) => {
              const hasScore = isValidScoreValue(p.Goles_casa) && isValidScoreValue(p.Goles_visitante);
              const matchDate = parseSpanishDate(p.fecha) || parseSpanishDate(jDateMap.get(jNum));
              const isPastOrPlayed =
                hasScore ||
                p.acta_cerrada === '1' ||
                jNum <= latestTargetJornada ||
                (matchDate !== null && matchDate <= todayEnd);
              if (isPastOrPlayed) disputedSet.add(jNum);
              return {
                id: `acta-${p.codacta || `${jNum}-${p.CodEquipo_local}-${p.CodEquipo_visitante}`}`,
                jornada: jNum,
                fecha: p.fecha || jDateMap.get(jNum) || '',
                hora: p.hora || '',
                campo: p.campojuego || '',
                codigoCampo: p.codigo_campo || '',
                arbitro: p.arbitro || '',
                local: p.Nombre_equipo_local || '',
                visitante: p.Nombre_equipo_visitante || '',
                codEquipoLocal: p.CodEquipo_local || '',
                codEquipoVisitante: p.CodEquipo_visitante || '',
                escudoLocal: prefixRffmImg(p.url_img_local),
                escudoVisitante: prefixRffmImg(p.url_img_visitante),
                golesLocal: hasScore ? p.Goles_casa : '',
                golesVisitante: hasScore ? p.Goles_visitante : '',
                codacta: p.codacta || '',
                actaUrl: p.codacta ? `https://www.rffm.es/acta-partido/${p.codacta}` : '',
                actaOficialUrl: p.codacta
                  ? `https://appweb.rffm.es/pnfg/NPcd/NFG_CmpActa1?cod_primaria=1000122&CodActa=${p.codacta}`
                  : '',
                estado: p.estado || '1',
                disputado: hasScore || p.acta_cerrada === '1',
              };
            });
        })
      );
      fetchedBatches.push(...batch.flat());
    }
    allMatches = fetchedBatches;
  }

  if (rivals.length === 0 && allMatches.length > 0) {
    const seenTeams = new Map<string, any>();
    allMatches.forEach((m: any) => {
      if (m.local && !isDummyRffmTeam(m.codEquipoLocal, m.local)) {
        const key = m.local.trim().toUpperCase();
        if (!seenTeams.has(key)) {
          seenTeams.set(key, {
            id: `rffm-team-${m.codEquipoLocal || seenTeams.size + 1}`,
            codequipo: m.codEquipoLocal || '',
            name: key,
            shortName: cleanTeamShortName(key),
            crestUrl: m.escudoLocal || '',
            isMyTeam: isOurClubTeamName(key, targetTeamName),
          });
        }
      }
      if (m.visitante && !isDummyRffmTeam(m.codEquipoVisitante, m.visitante)) {
        const key = m.visitante.trim().toUpperCase();
        if (!seenTeams.has(key)) {
          seenTeams.set(key, {
            id: `rffm-team-${m.codEquipoVisitante || seenTeams.size + 1}`,
            codequipo: m.codEquipoVisitante || '',
            name: key,
            shortName: cleanTeamShortName(key),
            crestUrl: m.escudoVisitante || '',
            isMyTeam: isOurClubTeamName(key, targetTeamName),
          });
        }
      }
    });
    rivals = Array.from(seenTeams.values());
  }

  const dedupedMatchesMap = new Map<string, any>();
  for (const m of allMatches) {
    const { _isPastOrPlayed: _p, _include: _c, ...clean } = m;
    const dedupKey = clean.codacta
      ? `cod:${String(clean.codacta).trim()}`
      : `j${clean.jornada}::${String(clean.codEquipoLocal || clean.local || '').trim().toUpperCase()}::${String(clean.codEquipoVisitante || clean.visitante || '').trim().toUpperCase()}`;
    const existing = dedupedMatchesMap.get(dedupKey);
    if (!existing) {
      dedupedMatchesMap.set(dedupKey, clean);
    } else {
      const existingHasScore = isValidScoreValue(existing.golesLocal) && isValidScoreValue(existing.golesVisitante);
      const nextHasScore = isValidScoreValue(clean.golesLocal) && isValidScoreValue(clean.golesVisitante);
      if ((!existingHasScore && nextHasScore) || (!existing.disputado && clean.disputado)) {
        dedupedMatchesMap.set(dedupKey, clean);
      }
    }
  }
  const cleanMatches = Array.from(dedupedMatchesMap.values()).sort(
    (a, b) => (Number(a.jornada) || 0) - (Number(b.jornada) || 0)
  );

  const jornadasDisputadas = Array.from(disputedSet).sort((a, b) => a - b);

  const seasonLabel = seasonLabelFromId(temporada, calendar?.temporada);

  return {
    ok: true,
    categoryName,
    temporada: seasonLabel,
    temporadaId: temporada,
    competicionId: competicion,
    grupoId: grupo,
    urlCalendario:
      input.calendarUrl ||
      `https://www.rffm.es/competicion/calendario?temporada=${temporada}&competicion=${competicion}&grupo=${grupo}&tipojuego=${tipojuego}`,
    urlClasificacion: `https://www.rffm.es/competicion/clasificaciones?temporada=${temporada}&competicion=${competicion}&grupo=${grupo}&tipojuego=${tipojuego}`,
    urlResultados: `https://www.rffm.es/competicion/resultados-y-jornadas?temporada=${temporada}&competicion=${competicion}&grupo=${grupo}&tipojuego=${tipojuego}`,
    urlActas: 'https://www.rffm.es/competiciones/acta',
    federationName: 'Real Federación de Fútbol de Madrid (RFFM)',
    rivals,
    matches: cleanMatches,
    jornadasDisputadas,
    lastSync: new Date().toISOString(),
  };
}

function mapRawCards(
  rawCards: any[] | undefined,
  equipo: 'local' | 'visitante',
  totalMinutes: number
): ActaCardRecord[] {
  if (!Array.isArray(rawCards)) return [];
  return rawCards.map((c: any) => {
    const isSecondYellow = String(c.segunda_amarilla || '').trim() === '1';
    const cardCode = String(c.codigo_tipo_amonestacion ?? c.tipo_tarjeta ?? '').trim();
    const isYellow = cardCode === '100' && !isSecondYellow;
    const parsedMin = parseMinuteStrict(c.minuto, totalMinutes);
    return {
      minuto: String(c.minuto ?? '').trim(),
      minutoValido: parsedMin.valid,
      nombreJugador: String(c.nombre_jugador || '').trim(),
      dorsal: String(c.dorsal ?? '').trim(),
      tipo: isSecondYellow ? 'doble_amarilla' : isYellow ? 'amarilla' : 'roja',
      equipo,
    };
  });
}

function mapRawGoals(
  rawGoals: any[] | undefined,
  equipo: 'local' | 'visitante',
  totalMinutes: number
): ActaGoalRecord[] {
  if (!Array.isArray(rawGoals)) return [];
  return rawGoals.map((gl: any) => {
    const tipoStr = String(gl.tipo_gol || 'normal').trim() || 'normal';
    const esPropiaPuerta = tipoStr === '102';
    const parsedMin = parseMinuteStrict(gl.minuto, totalMinutes);
    return {
      minuto: String(gl.minuto ?? '').trim(),
      minutoValido: parsedMin.valid,
      nombreJugador: String(gl.nombre_jugador || '').trim(),
      dorsal: String(gl.dorsal ?? '').trim(),
      tipo: tipoStr,
      esPropiaPuerta,
      equipo,
    };
  });
}

function mapRawSubstitutions(
  rawSubs: any[] | undefined,
  equipo: 'local' | 'visitante',
  totalMinutes: number,
  halfMinutes: number
): ActaSubstitutionRecord[] {
  if (!Array.isArray(rawSubs)) return [];
  return rawSubs.map((s: any) => {
    const parsedMin = parseMinuteStrict(s.minuto, totalMinutes);
    const minuteNum = parsedMin.valid && parsedMin.clamped !== null ? parsedMin.clamped : halfMinutes + 1;
    const periodo: ActaSubstitutionRecord['periodo'] =
      minuteNum === halfMinutes
        ? 'Descanso'
        : minuteNum < halfMinutes
          ? '1ª Parte'
          : '2ª Parte';

    return {
      minuto: String(s.minuto ?? '').trim(),
      minutoNum: parsedMin.valid && parsedMin.clamped !== null ? parsedMin.clamped : undefined,
      minutoValido: parsedMin.valid,
      periodo,
      equipo,
      dorsalEntra: String(s.entradorsal ?? '').trim(),
      nombreEntra: String(s.nombre_jugador_entra || '').trim(),
      codjugadorEntra: String(s.codjugador_entra || '').trim(),
      dorsalSale: String(s.saledorsal ?? '').trim(),
      nombreSale: String(s.nombre_jugador_sale || '').trim(),
      codjugadorSale: String(s.codjugador_sale || '').trim(),
    };
  });
}

export function buildDetailedActaFromRffmGame(
  g: RffmRawActaGame & Record<string, any>,
  jornadaHint: number,
  totalMinutes: number
): DetailedActa {
  const halfMinutes = Math.round(totalMinutes / 2);
  const codacta = String(g.codacta || '').trim();
  const parsedJornada = parseInt(String(g.jornada ?? ''), 10);
  const jornada = Number.isFinite(parsedJornada) && parsedJornada > 0 ? parsedJornada : jornadaHint || 0;
  const golesLocal = parseInt(String(g.goles_local ?? ''), 10);
  const golesVisitante = parseInt(String(g.goles_visitante ?? ''), 10);

  const hasScore = Number.isFinite(golesLocal) && Number.isFinite(golesVisitante);
  const hasLineup =
    (Array.isArray(g.jugadores_equipo_local) && g.jugadores_equipo_local.length > 0) ||
    (Array.isArray(g.jugadores_equipo_visitante) && g.jugadores_equipo_visitante.length > 0);

  return {
    codacta,
    jornada,
    fecha: String(g.fecha || '').trim(),
    hora: String(g.hora || '').trim(),
    campo: String(g.campo || '').trim(),
    arbitro: String(g.arbitro || g.arbitros_partido?.[0]?.nombre_arbitro || '').trim(),
    local: String(g.equipo_local || '').trim(),
    visitante: String(g.equipo_visitante || '').trim(),
    golesLocal: Number.isFinite(golesLocal) ? golesLocal : 0,
    golesVisitante: Number.isFinite(golesVisitante) ? golesVisitante : 0,
    actaCerrada: String(g.acta_cerrada || '') === '1' || hasScore || hasLineup,
    jugadoresLocal: [],
    jugadoresVisitante: [],
    tarjetas: [
      ...mapRawCards(g.tarjetas_equipo_local, 'local', totalMinutes),
      ...mapRawCards(g.tarjetas_equipo_visitante, 'visitante', totalMinutes),
    ],
    goles: [
      ...mapRawGoals(g.goles_equipo_local, 'local', totalMinutes),
      ...mapRawGoals(g.goles_equipo_visitante, 'visitante', totalMinutes),
    ],
    sustituciones: [
      ...mapRawSubstitutions(g.sustituciones_equipo_local, 'local', totalMinutes, halfMinutes),
      ...mapRawSubstitutions(g.sustituciones_equipo_visitante, 'visitante', totalMinutes, halfMinutes),
    ],
    actaUrl: codacta ? `https://www.rffm.es/acta-partido/${codacta}` : '',
  };
}

export function buildRivalsSummaryFromDetailedActas(actas: DetailedActa[]): Record<string, RivalActaSummary> {
  const rivalsSummary: Record<string, RivalActaSummary> = {};

  const ensureRival = (rawName: string) => {
    const clean = (rawName || '').trim();
    if (!clean || isDummyRffmTeam('', clean)) return null;
    if (!rivalsSummary[clean]) {
      rivalsSummary[clean] = {
        name: clean,
        shortName: cleanTeamShortName(clean),
        partidosJugados: 0,
        amarillas: 0,
        doblesAmarillas: 0,
        rojas: 0,
        golesFavor: 0,
        golesContra: 0,
        jugadoresAmonestados: [],
        goleadores: [],
      };
    }
    return rivalsSummary[clean];
  };

  for (const acta of actas) {
    const localSummary = ensureRival(acta.local);
    const visitSummary = ensureRival(acta.visitante);

    if (localSummary) localSummary.partidosJugados += 1;
    if (visitSummary) visitSummary.partidosJugados += 1;

    for (const card of acta.tarjetas || []) {
      const target = card.equipo === 'local' ? localSummary : visitSummary;
      if (!target) continue;
      if (card.tipo === 'amarilla') {
        target.amarillas += 1;
      } else if (card.tipo === 'doble_amarilla') {
        target.doblesAmarillas = (target.doblesAmarillas || 0) + 1;
        target.rojas += 1;
      } else {
        target.rojas += 1;
      }
      target.jugadoresAmonestados.push({
        nombre: card.nombreJugador,
        jornada: acta.jornada,
        minuto: card.minuto || '',
        esRoja: card.tipo !== 'amarilla',
        esDobleAmarilla: card.tipo === 'doble_amarilla',
      });
    }

    for (const gol of acta.goles || []) {
      // RFFM tipo_gol = "102" (propia puerta) sits inside the conceding team's array:
      // credit GF to the opposite team and GC to the array team, and do NOT credit scorer!
      const isOwnGoal = Boolean(gol.esPropiaPuerta || String(gol.tipo || '').trim() === '102');
      const gfTarget = isOwnGoal
        ? gol.equipo === 'local'
          ? visitSummary
          : localSummary
        : gol.equipo === 'local'
          ? localSummary
          : visitSummary;
      const gcTarget = isOwnGoal
        ? gol.equipo === 'local'
          ? localSummary
          : visitSummary
        : gol.equipo === 'local'
          ? visitSummary
          : localSummary;

      if (gfTarget) {
        gfTarget.golesFavor += 1;
        if (!isOwnGoal && gol.nombreJugador) {
          gfTarget.goleadores.push({
            nombre: gol.nombreJugador,
            jornada: acta.jornada,
            minuto: gol.minuto || '',
          });
        }
      }
      if (gcTarget) {
        gcTarget.golesContra += 1;
      }
    }
  }

  return rivalsSummary;
}

export async function syncActasDetailedData(input: {
  calendarUrl?: string;
  temporada?: string;
  competicion?: string;
  grupo?: string;
  tipojuego?: string;
  teamName?: string;
  categoryName?: string;
  matchDurationMinutes?: number;
  matches?: Array<{ codacta: string; jornada?: number; fecha?: string }>;
  codactas?: string[];
  maxActas?: number;
  fetchGameByCodacta?: (codacta: string) => Promise<RffmRawActaGame | null>;
}) {
  const parsed = parseRffmUrlParams(input);
  const temporada = parsed.temporada || '22';
  const competicion = parsed.competicion;
  const grupo = parsed.grupo;
  let tipojuego = parsed.tipojuego || '1';
  const targetTeamName = (input.teamName || '').toString().trim();

  const explicitMatches: Array<{ codacta: string; jornada: number }> = [];
  const seenExplicit = new Set<string>();
  if (Array.isArray(input.matches)) {
    for (const m of input.matches) {
      const code = String(m?.codacta || '').trim();
      if (code && !seenExplicit.has(code)) {
        seenExplicit.add(code);
        explicitMatches.push({
          codacta: code,
          jornada: typeof m?.jornada === 'number' && m.jornada > 0 ? m.jornada : 0,
        });
      }
    }
  } else if (Array.isArray(input.codactas)) {
    for (const c of input.codactas) {
      const code = String(c || '').trim();
      if (code && !seenExplicit.has(code)) {
        seenExplicit.add(code);
        explicitMatches.push({ codacta: code, jornada: 0 });
      }
    }
  }

  if (explicitMatches.length === 0 && (!competicion || !grupo)) {
    const err: any = new Error(
      'Debe especificarse la competición y grupo RFFM (calendarUrl o competicion/grupo), o un lote de codactas.'
    );
    err.statusCode = 400;
    throw err;
  }

  let categoryName = (input.categoryName || '').trim() || 'Competición RFFM';
  let calendar: any = null;
  let activeResults: any = null;
  let standingsData: any = null;
  const discoveredMatches: Array<{ codacta: string; jornada: number }> = [];

  if (explicitMatches.length === 0) {
    const candidateGameTypes = Array.from(new Set([tipojuego, '1', '2', '3']));

    const [calFirst, stFirst, resFirst] = await Promise.all([
      fetchRffmPageProps(
        `https://www.rffm.es/competicion/calendario?temporada=${temporada}&competicion=${competicion}&grupo=${grupo}&tipojuego=${tipojuego}`
      ),
      fetchRffmPageProps(
        `https://www.rffm.es/competicion/clasificaciones?temporada=${temporada}&competicion=${competicion}&grupo=${grupo}&tipojuego=${tipojuego}`
      ),
      fetchRffmPageProps(
        `https://www.rffm.es/competicion/resultados-y-jornadas?temporada=${temporada}&competicion=${competicion}&grupo=${grupo}&tipojuego=${tipojuego}`
      ),
    ]);
    standingsData = stFirst?.standings || null;
    activeResults = resFirst?.results || null;

    if (calFirst?.calendar?.rounds?.length > 0) {
      calendar = calFirst.calendar;
    } else {
      const others = candidateGameTypes.filter((t) => t !== tipojuego);
      const otherRes = await Promise.all(
        others.map(async (tj) => ({
          tj,
          cal: (
            await fetchRffmPageProps(
              `https://www.rffm.es/competicion/calendario?temporada=${temporada}&competicion=${competicion}&grupo=${grupo}&tipojuego=${tj}`
            )
          )?.calendar,
        }))
      );
      const found = otherRes.find((x) => x.cal?.rounds?.length > 0);
      if (found) {
        calendar = found.cal;
        tipojuego = found.tj;
      }
    }

    const seenCodactas = new Set<string>();
    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);
    const activeResJornada = parseInt(activeResults?.jornada || '0', 10) || 0;
    const maxStandingsJugados = (standingsData?.clasificacion || []).reduce(
      (max: number, t: any) => Math.max(max, parseInt(t.jugados, 10) || 0),
      0
    );
    const latestTargetJornada = Math.max(activeResJornada, maxStandingsJugados);

    if (calendar) {
      const compLabel = (calendar.competicion || '').trim();
      const grpLabel = (calendar.grupo || '').trim();
      if (compLabel || grpLabel) {
        categoryName = `${compLabel}${grpLabel ? ` - ${grpLabel}` : ''}`.trim();
      }

      for (const round of calendar.rounds || []) {
        const jNum = parseInt(round.codjornada, 10);
        if (isNaN(jNum)) continue;
        const roundDate = parseSpanishDate(round.jornada);
        for (const p of round.equipos || []) {
          if (!p.codacta) continue;
          if (
            isDummyRffmTeam(p.codigo_equipo_local, p.equipo_local) ||
            isDummyRffmTeam(p.codigo_equipo_visitante, p.equipo_visitante)
          ) {
            continue;
          }
          const hasScore =
            (p.goles_casa !== '' && p.goles_casa !== null && p.goles_casa !== undefined) ||
            (p.goles_visitante !== '' && p.goles_visitante !== null && p.goles_visitante !== undefined);
          const matchDate = parseSpanishDate(p.fecha) || roundDate;
          const isEligible =
            hasScore || jNum <= latestTargetJornada || (matchDate !== null && matchDate <= todayEnd);
          if (!isEligible) continue;
          const codStr = String(p.codacta).trim();
          if (codStr && !seenCodactas.has(codStr)) {
            seenCodactas.add(codStr);
            discoveredMatches.push({ codacta: codStr, jornada: jNum });
          }
        }
      }
    }

    if (activeResJornada > 0 && Array.isArray(activeResults?.partidos)) {
      for (const p of activeResults.partidos) {
        const codStr = String(p.codacta || '').trim();
        if (!codStr || seenCodactas.has(codStr)) continue;
        if (
          isDummyRffmTeam(p.CodEquipo_local, p.Nombre_equipo_local) ||
          isDummyRffmTeam(p.CodEquipo_visitante, p.Nombre_equipo_visitante)
        ) {
          continue;
        }
        seenCodactas.add(codStr);
        discoveredMatches.push({ codacta: codStr, jornada: activeResJornada });
      }
    }

    discoveredMatches.sort((a, b) => a.jornada - b.jornada);
  } else {
    explicitMatches.sort((a, b) => a.jornada - b.jornada);
  }

  const fullMatchPool = explicitMatches.length > 0 ? explicitMatches : discoveredMatches;
  const maxBatchLimit = Math.max(1, Math.min(25, input.maxActas ?? 16));
  const matchesToProcess = fullMatchPool.slice(0, maxBatchLimit);
  const pendingCodactas = fullMatchPool.slice(maxBatchLimit).map((m) => m.codacta);

  const duration = resolveServerMatchDuration({
    matchDurationMinutes: input.matchDurationMinutes,
    competicionId: competicion,
    temporadaId: temporada,
    categoryName,
    teamName: targetTeamName,
  });

  const isCustomFetcher = Boolean(input.fetchGameByCodacta);
  const fetchGame = input.fetchGameByCodacta || defaultFetchRffmGameByCodacta;
  const concurrency = isCustomFetcher ? 3 : 2;
  const interBatchDelayMs = isCustomFetcher ? 0 : 120;
  const recoveryDelayMs = isCustomFetcher ? 0 : 350;

  const isGameUsable = (g: RffmRawActaGame | null): g is RffmRawActaGame & Record<string, any> => {
    return Boolean(
      g &&
        (g.equipo_local || g.equipo_visitante) &&
        (g.acta_cerrada === '1' ||
          (g.goles_local !== '' && g.goles_local !== null && g.goles_local !== undefined) ||
          (Array.isArray(g.jugadores_equipo_local) && g.jugadores_equipo_local.length > 0) ||
          (Array.isArray(g.jugadores_equipo_visitante) && g.jugadores_equipo_visitante.length > 0))
    );
  };

  const fetchedActas: Array<{ item: { codacta: string; jornada: number }; g: RffmRawActaGame & Record<string, any> }> = [];
  const retryQueue: Array<{ codacta: string; jornada: number }> = [];
  const failedCodactas: Array<{ codacta: string; reason: string }> = [];

  for (let i = 0; i < matchesToProcess.length; i += concurrency) {
    if (i > 0 && interBatchDelayMs > 0) {
      await sleep(interBatchDelayMs);
    }
    const batch = matchesToProcess.slice(i, i + concurrency);
    const batchGames = await Promise.all(
      batch.map(async (item) => {
        try {
          const g = await fetchGame(item.codacta);
          if (isGameUsable(g)) return { status: 'ok' as const, item, g };
          return { status: 'retry' as const, item };
        } catch {
          return { status: 'retry' as const, item };
        }
      })
    );
    for (const r of batchGames) {
      if (r.status === 'ok') fetchedActas.push({ item: r.item, g: r.g });
      else retryQueue.push(r.item);
    }
  }

  if (retryQueue.length > 0) {
    if (recoveryDelayMs > 0) await sleep(recoveryDelayMs);
    for (let idx = 0; idx < retryQueue.length; idx++) {
      if (idx > 0 && recoveryDelayMs > 0) await sleep(Math.min(300, recoveryDelayMs));
      const item = retryQueue[idx];
      try {
        const g = await fetchGame(item.codacta);
        if (isGameUsable(g)) {
          fetchedActas.push({ item, g });
        } else {
          failedCodactas.push({
            codacta: item.codacta,
            reason: 'Acta no publicada o vacía temporalmente en RFFM tras reintento.',
          });
        }
      } catch (err: any) {
        failedCodactas.push({
          codacta: item.codacta,
          reason: err?.message || 'Error descargando acta desde RFFM.',
        });
      }
    }
  }

  const playersSummary: Record<string, any> = {};
  const detailedActas: DetailedActa[] = [];

  for (const { item, g } of fetchedActas) {
    try {
      const detailed = buildDetailedActaFromRffmGame(g, item.jornada, duration.totalMinutes);
      detailedActas.push(detailed);

      // Update club player summary if our club participates in this match
      const isLocalOurClub = isOurClubTeamName(g.equipo_local || '', targetTeamName);
      const isVisitOurClub = isOurClubTeamName(g.equipo_visitante || '', targetTeamName);
      if (!isLocalOurClub && !isVisitOurClub) continue;

      const ourSide: 'local' | 'visitante' = isLocalOurClub ? 'local' : 'visitante';
      const rivalTeamName = isLocalOurClub ? g.equipo_visitante || '' : g.equipo_local || '';
      const ourPlayers = isLocalOurClub
        ? g.jugadores_equipo_local || []
        : g.jugadores_equipo_visitante || [];
      const ourCards = isLocalOurClub
        ? g.tarjetas_equipo_local || []
        : g.tarjetas_equipo_visitante || [];
      const ourGoals = isLocalOurClub
        ? g.goles_equipo_local || []
        : g.goles_equipo_visitante || [];

      for (const p of ourPlayers) {
        const name = (p.nombre_jugador || '').trim().toUpperCase();
        if (!name) continue;

        const parts = name.split(',');
        const short = parts.length > 1 ? parts[1].trim() : name;
        const firstName = short.split(' ')[0];

        if (!playersSummary[name]) {
          playersSummary[name] = {
            nombreCompleto: name,
            nombreCorto: firstName || short,
            dorsal: String(p.dorsal ?? ''),
            convocatorias: 0,
            titularidades: 0,
            suplencias: 0,
            minutos: 0,
            goles: 0,
            amarillas: 0,
            rojas: 0,
            estaSancionado: false,
            partidosSancion: 0,
            motivoSancion: '',
            esApercibido: false,
            partidos: [],
          };
        }

        playersSummary[name].convocatorias += 1;
        const isTitular = p.titular === '1';
        const playedMins = isTitular ? duration.totalMinutes : duration.halfMinutes;
        if (isTitular) {
          playersSummary[name].titularidades += 1;
          playersSummary[name].minutos += duration.totalMinutes;
        } else {
          playersSummary[name].suplencias += 1;
          playersSummary[name].minutos += duration.halfMinutes;
        }

        playersSummary[name].partidos.push({
          jornada: detailed.jornada,
          rival: rivalTeamName,
          fecha: detailed.fecha,
          titular: isTitular,
          minutos: playedMins,
          goles: 0,
          amarillas: 0,
          rojas: 0,
          codacta: item.codacta,
        });
      }

      for (const c of ourCards) {
        const name = (c.nombre_jugador || '').trim().toUpperCase();
        if (playersSummary[name]) {
          const isSecondYellow = String(c.segunda_amarilla || '').trim() === '1';
          if (String(c.codigo_tipo_amonestacion || '').trim() === '100' && !isSecondYellow) {
            playersSummary[name].amarillas += 1;
          } else {
            playersSummary[name].rojas += 1;
          }
        }
      }

      for (const gl of ourGoals) {
        // Own goal (tipo_gol === '102') is NOT scored in rival net by this player
        if (String(gl.tipo_gol || '').trim() === '102') continue;
        const name = (gl.nombre_jugador || '').trim().toUpperCase();
        if (playersSummary[name]) {
          playersSummary[name].goles += 1;
        }
      }
      void ourSide;
    } catch (actaErr) {
      console.warn(`Error processing acta ${item.codacta}:`, actaErr);
    }
  }

  Object.values(playersSummary).forEach((p: any) => {
    if (p.rojas > 0) {
      p.estaSancionado = true;
      p.partidosSancion = 1;
      p.motivoSancion = 'Expulsión directa o doble amarilla en acta arbitral';
    } else if (p.amarillas > 0 && p.amarillas % 5 === 0) {
      p.estaSancionado = true;
      p.partidosSancion = 1;
      p.motivoSancion = `Acumulación de ${p.amarillas} tarjetas amarillas (Ciclo RFFM)`;
    } else if (p.amarillas > 0 && p.amarillas % 5 === 4) {
      p.esApercibido = true;
    }
  });

  const rivalsSummary = buildRivalsSummaryFromDetailedActas(detailedActas);

  return {
    teamName: targetTeamName,
    categoryName,
    temporada: seasonLabelFromId(temporada, calendar?.temporada),
    temporadaId: temporada,
    competicionId: competicion,
    grupoId: grupo,
    totalPlayedWithCodacta: fullMatchPool.length,
    pendingCodactas,
    failedCodactas,
    updatedAt: new Date().toISOString(),
    playersSummary,
    rivalsSummary,
    actas: detailedActas,
  };
}
