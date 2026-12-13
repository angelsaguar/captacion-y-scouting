export type PlayerIdentitySource = 'codjugador' | 'nombre_dorsal_fallback';

export type MinuteIntegrityStatus =
  | 'completo'
  | 'incompleto_cambios_sin_minuto'
  | 'incompleto_sin_participacion_ni_sustituciones'
  | 'incompleto_participacion_sin_minuto'
  | 'incompleto_minuto_invalido'
  | 'incompleto_sustitucion_inconsistente'
  | 'incompleto_sin_alineacion';

export interface PlayerSubstitutionInterval {
  inMinute: number;
  outMinute: number;
}

export interface PlayerMatchAppearance {
  playerKey: string; // Preferentemente "rffm:<codjugador>"
  codjugador: string;
  identitySource: PlayerIdentitySource;
  initials: string; // Ej: "M. G. L."
  dorsal: string;
  authorizedName: string; // Nombre completo oficial en acta (revelado solo bajo demanda autorizada)
  esPortera: boolean;
  esCapitana: boolean;
  titular: boolean;
  suplente: boolean;
  partidoDisputado: boolean;
  minutosJugados: number | null; // null cuando el acta carece de minutaje fiable (no se estima)
  integrityStatus: MinuteIntegrityStatus;
  integrityReason?: string;
  intervals: PlayerSubstitutionInterval[];
  minutoEntrada: number | null;
  minutoSalida: number | null;
  goles: number;
  tarjetasAmarillas: number;
  doblesAmarillas: number;
  tarjetasRojas: number;
}

export interface TeamActaPlayerExtraction {
  codacta: string;
  actaUrl: string;
  jornada: number;
  fecha: string;
  local: string;
  visitante: string;
  targetTeamSide: 'local' | 'visitante';
  targetTeamNameInActa: string;
  rivalTeamNameInActa: string;
  golesLocal: number | null;
  golesVisitante: number | null;
  golesEquipo: number | null;
  golesRival: number | null;
  actaCerrada: boolean;
  matchDurationMinutes: number;
  teamIntegrityStatus: MinuteIntegrityStatus;
  teamIntegrityReason?: string;
  substitutionsRecordedCount: number;
  players: PlayerMatchAppearance[];
  extractedAt: string;
}

export interface RffmPlayerScopeParams {
  temporadaId: string;
  competicionId: string;
  grupoId: string;
  canonicalTeamKey: string;
}

export interface TeamPlayerStatsCache {
  scopeKey: string;
  temporadaId: string;
  competicionId: string;
  grupoId: string;
  canonicalTeamKey: string;
  teamDisplayName: string;
  matchDurationMinutes: number;
  updatedAt: string;
  actasByCodacta: Record<string, TeamActaPlayerExtraction>;
}

export interface PlayerJornadaEvolutionPoint {
  jornada: number;
  codacta: string;
  fecha: string;
  rival: string;
  esLocal: boolean;
  resultado: string;
  actaUrl: string;
  convocado: boolean;
  titular: boolean;
  suplente: boolean;
  partidoDisputado: boolean;
  minutosJugados: number | null;
  integrityStatus: MinuteIntegrityStatus;
  integrityReason?: string;
  minutoEntrada: number | null;
  minutoSalida: number | null;
  goles: number;
  tarjetasAmarillas: number;
  doblesAmarillas: number;
  tarjetasRojas: number;
}

export interface AggregatedPlayerSeasonStats {
  playerKey: string;
  codjugador: string;
  identitySource: PlayerIdentitySource;
  initials: string;
  dorsalMostFrequent: string;
  dorsalesUsados: string[];
  authorizedName: string;
  esPortera: boolean;
  partidosConvocado: number;
  partidosDisputados: number;
  titularidades: number;
  suplenciasTotales: number;
  suplenciasConParticipacion: number;
  suplenciasSinParticipacion: number;
  minutosTotales: number;
  promedioMinutosPorPartido: number | null; // Calculado únicamente sobre partidos con minutaje completo
  partidosConMinutosCompletos: number;
  partidosConMinutosIncompletos: number;
  porcentajeParticipacion: number; // % de partidos del tramo disputados por la jugadora
  porcentajeMinutosDisponibles: number | null; // % sobre (partidosConMinutosCompletos * matchDurationMinutes)
  goles: number;
  tarjetasAmarillas: number;
  doblesAmarillas: number;
  tarjetasRojas: number;
  evolucionPorJornada: PlayerJornadaEvolutionPoint[];
}

export type PlayerSortField =
  | 'minutos'
  | 'goles'
  | 'partidosDisputados'
  | 'titularidades'
  | 'tarjetas'
  | 'nombre';

export type JornadaStretchMode = 'all' | 'last5' | 'range';

export interface JornadaStretchFilter {
  mode: JornadaStretchMode;
  fromJornada?: number;
  toJornada?: number;
}
