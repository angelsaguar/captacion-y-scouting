import React, { useState, useEffect, useMemo } from 'react';
import { CLUB_TEAMS } from '@/types';
import { getCategoryMatchDuration, normalizeMatchMinutesForTeam, migrateAllStoredMatches } from '@/lib/matchDuration';
import {
  ensureScoutingPlayersHydrated,
  getScoutingLocalPlayers,
  SCOUTING_PLAYERS_UPDATED_EVENT,
} from '@/lib/scoutingPlayersStore';
import { toast } from 'sonner';
import { 
  BarChart, 
  Bar, 
  XAxis, 
  YAxis, 
  CartesianGrid, 
  Tooltip, 
  Legend, 
  ResponsiveContainer,
  LineChart,
  Line,
  PieChart,
  Pie,
  Cell,
  LabelList
} from 'recharts';
import { 
  BarChart3, 
  Activity, 
  TrendingUp, 
  Users, 
  Award, 
  ShieldAlert,
  Clock,
  Zap,
  Shield,
  Target,
  Flag,
  AlertTriangle,
  ArrowUpDown,
  Download,
  Search,
  Check,
  RefreshCw,
  SlidersHorizontal,
  Table as TableIcon,
  ExternalLink,
  FileText,
  CheckCircle2
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { 
  getTeamActasData, 
  getPlayerActaStats, 
  ACTAS_DATA_UPDATED
} from '@/lib/actasArbitrales';
import {
  getTeamCompetitionConfig,
  hydrateCompetitionMatchesFromIndexedDb,
  COMPETITION_UPDATED_EVENT,
} from '@/lib/teamCompetitions';
import { syncTeamWithFederationFull } from '@/lib/liveRivalStats';
import {
  fetchTeamMatchesFromFirestore,
  findMatchesNeedingCloudSync,
  getDeletedMatchIdsForTeam,
  isFirebaseAuthReady,
  isMatchMarkedDeleted,
  mergeMatchRecords,
  sanitizeFirestoreId,
  subscribeToTeamMatchesFromFirestore,
  upsertTeamMatchesToFirestore
} from '@/lib/firestoreMatches';
import { computeTeamTrainingAttendanceSummary } from '@/lib/trainingAttendance';
import {
  hydrateRffmPlayerStatsFromIndexedDb,
  PLAYER_STATS_UPDATED_EVENT,
} from '@/lib/rffmPlayerStatsStore';
import {
  buildPlayerMinutesMatrix,
  exportMinutesMatrixToExcel,
  resolveTeamPlayerStatsCacheForClubTeam,
  type ClubMatchInput,
  type ConflictResolutionChoice,
  type JornadaMatrixColumn,
  type MinutesConflictRecord,
  type PlayerMinutesMatrixRow,
  type RosterPlayerInput,
} from '@/lib/playerMinutesMatrix';
import PlayerMinutesMatrixSection, {
  buildManualMatchStubForColumn,
  type JornadaFilterMode,
  type MatrixSortTarget,
} from '@/components/estadisticas/PlayerMinutesMatrixSection';
import PlayerMinutesEvolutionChart from '@/components/estadisticas/PlayerMinutesEvolutionChart';
import MatchStatsModal from '@/components/partidos/MatchStatsModal';

interface TeamPlayer {
  id: string;
  nombre: string;
  apellidos: string;
  dorsal: string;
  posicion: string;
  foto_url?: string;
  estado_fisico?: string;
}

interface MatchPlayerStat {
  playerId: string;
  nombre: string;
  apellidos: string;
  dorsal: string;
  posicion: string;
  posicionActiva?: string;
  stats_por_posicion?: Record<string, any>;
  titular?: boolean;
  suplente?: boolean;
  minutos?: number;
  tarjetas_amarillas?: number;
  tarjetas_rojas?: number;
  goles_metidos?: number;
  asistencias?: number;
  goles_encajados?: number;
  perdidas_balon?: number;
  recuperaciones_balon?: number;
  corners_favor?: number;
  corners_contra?: number;
  faltas_favor?: number;
  faltas_contra?: number;
}

interface Match {
  id: string;
  rival: string;
  fecha: string;
  hora: string;
  tipo?: 'Local' | 'Visitante';
  competicion?: string;
  estado: string;
  goles_favor?: number;
  goles_contra?: number;
  _updatedAtMs?: number;
  estadisticas?: {
    has_live_stats?: boolean;
    jugadoras_stats?: MatchPlayerStat[];
    totales_equipo?: {
      recuperaciones_balon?: number;
      perdidas_balon?: number;
      corners_favor?: number;
      corners_contra?: number;
      faltas_favor?: number;
      faltas_contra?: number;
      goles_favor?: number;
      goles_contra?: number;
      asistencias?: number;
      tarjetas_amarillas?: number;
      tarjetas_rojas?: number;
    };
  };
}

interface AggregatedPlayerStat {
  id: string;
  nombre: string;
  apellidos: string;
  dorsal: string;
  posicion: string;
  partidosJugados: number;
  titularidades: number;
  minutos: number;
  goles: number;
  asistencias: number;
  goles_encajados: number;
  recuperaciones: number;
  perdidas: number;
  balanceBalon: number;
  amarillas: number;
  rojas: number;
  corners_favor: number;
  corners_contra: number;
  faltas_favor: number;
  faltas_contra: number;
  estaSancionado?: boolean;
  partidosSancion?: number;
  motivoSancion?: string;
  esApercibido?: boolean;
}

export default function Estadisticas() {
  const [selectedTeam, setSelectedTeam] = useState<string>(CLUB_TEAMS[0]);
  const [activeTab, setActiveTab] = useState<'resumen' | 'juego' | 'tabla' | 'asistencia' | 'actas_disciplina'>('resumen');
  const [actasVersion, setActasVersion] = useState(0);
  const [isSyncingActas, setIsSyncingActas] = useState(false);

  useEffect(() => {
    const handleActasUpdated = () => setActasVersion(v => v + 1);
    window.addEventListener(ACTAS_DATA_UPDATED, handleActasUpdated);
    window.addEventListener(COMPETITION_UPDATED_EVENT, handleActasUpdated);
    return () => {
      window.removeEventListener(ACTAS_DATA_UPDATED, handleActasUpdated);
      window.removeEventListener(COMPETITION_UPDATED_EVENT, handleActasUpdated);
    };
  }, []);
  
  // Data states
  const [totalPlayers, setTotalPlayers] = useState(0);
  const [positionData, setPositionData] = useState<any[]>([]);
  const [matchData, setMatchData] = useState<any[]>([]);
  const [matchStatsTimeline, setMatchStatsTimeline] = useState<any[]>([]);
  const [attendanceData, setAttendanceData] = useState<any[]>([]);
  const [sessionTrendData, setSessionTrendData] = useState<any[]>([]);
  const [playerAttendanceRank, setPlayerAttendanceRank] = useState<any[]>([]);
  const [playerMatchParticipationRank, setPlayerMatchParticipationRank] = useState<any[]>([]);
  const [finishedMatchesCount, setFinishedMatchesCount] = useState<number>(0);
  const matchDuration = getCategoryMatchDuration(selectedTeam);
  
  // Custom derived states for full player stats
  const [playerMinutesData, setPlayerMinutesData] = useState<any[]>([]);
  const [minutesFilterMode, setMinutesFilterMode] = useState<'all' | 'con_minutos' | 'top10'>('all');
  const [minutesChartLayout, setMinutesChartLayout] = useState<'vertical' | 'horizontal'>('vertical');
  const [goalscorers, setGoalscorers] = useState<AggregatedPlayerStat[]>([]);
  const [topAssists, setTopAssists] = useState<AggregatedPlayerStat[]>([]);
  const [topRecuperadoras, setTopRecuperadoras] = useState<AggregatedPlayerStat[]>([]);
  const [topPerdidas, setTopPerdidas] = useState<AggregatedPlayerStat[]>([]);
  const [cardsData, setCardsData] = useState<AggregatedPlayerStat[]>([]);
  const [goalkeepersConceded, setGoalkeepersConceded] = useState<AggregatedPlayerStat[]>([]);
  const [masterPlayerStats, setMasterPlayerStats] = useState<AggregatedPlayerStat[]>([]);

  // Per-jornada minutes matrix, evolution & manual modal states
  const [rawPlayersList, setRawPlayersList] = useState<RosterPlayerInput[]>([]);
  const [rawMatchesList, setRawMatchesList] = useState<ClubMatchInput[]>([]);
  const [matrixTemporada, setMatrixTemporada] = useState<string>('TODAS');
  const [matrixJornadaFilterMode, setMatrixJornadaFilterMode] = useState<JornadaFilterMode>('all');
  const [matrixJornadaFrom, setMatrixJornadaFrom] = useState<number>(1);
  const [matrixJornadaTo, setMatrixJornadaTo] = useState<number>(30);
  const [matrixSpecificJornadaKey, setMatrixSpecificJornadaKey] = useState<string>('TODAS');
  const [matrixPlayerSearch, setMatrixPlayerSearch] = useState<string>('');
  const [matrixOnlyWithMinutes, setMatrixOnlyWithMinutes] = useState<boolean>(false);
  const [matrixSortTarget, setMatrixSortTarget] = useState<MatrixSortTarget>({ type: 'total' });
  const [matrixSortDirection, setMatrixSortDirection] = useState<'asc' | 'desc'>('desc');
  const [evolutionSelectedIds, setEvolutionSelectedIds] = useState<string[]>([]);
  const [editingStatsMatch, setEditingStatsMatch] = useState<ClubMatchInput | null>(null);
  const [matrixRevision, setMatrixRevision] = useState<number>(0);

  // Table filter and sort states
  const [tableSearch, setTableSearch] = useState('');
  const [tablePositionFilter, setTablePositionFilter] = useState('TODAS');
  const [sortField, setSortField] = useState<keyof AggregatedPlayerStat>('goles');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');

  const [overallStats, setOverallStats] = useState({
    avgGoalsScored: 0,
    avgGoalsConceded: 0,
    totalGoalsScored: 0,
    totalGoalsConceded: 0,
    totalAsistencias: 0,
    totalRecuperaciones: 0,
    totalPerdidas: 0,
    totalCornersFavor: 0,
    totalCornersContra: 0,
    totalFaltasFavor: 0,
    totalFaltasContra: 0,
    totalAmarillas: 0,
    totalRojas: 0,
    attendanceRate: 0,
    totalGames: 0,
    matchParticipationRate: 0
  });

  const loadAllData = () => {
    // 1. Fetch Players
    const rosterKey = `team_roster_${selectedTeam}`;
    const savedRoster = localStorage.getItem(rosterKey);
    let playersList: TeamPlayer[] = savedRoster ? JSON.parse(savedRoster) : [];

    // Reconcile with signed players from scouting assigned to this team (IndexedDB-backed)
    try {
      const scList = getScoutingLocalPlayers();
      if (scList.length > 0) {
        scList.forEach((sp: any) => {
          const matchTeam = sp.equipo_asignado ? sp.equipo_asignado.toUpperCase() === selectedTeam.toUpperCase() : false;
          if (matchTeam) {
            const alreadyInRoster = playersList.some(p => 
              p.id === sp.id || 
              (p.nombre?.trim().toLowerCase() === sp.nombre?.trim().toLowerCase() && 
               (p.apellidos || '').trim().toLowerCase() === (sp.apellidos || '').trim().toLowerCase())
            );
            if (!alreadyInRoster) {
              playersList.push({
                id: sp.id || `p-${Date.now()}-${Math.random()}`,
                nombre: sp.nombre,
                apellidos: sp.apellidos || '',
                dorsal: sp.dorsal || '',
                posicion: sp.posicion || 'Campo',
                foto_url: sp.foto_url || '',
                estado_fisico: 'Disponible'
              });
            }
          }
        });
      }
    } catch {}

    setTotalPlayers(playersList.length);
    setRawPlayersList(playersList);

    // Derive position distribution
    const positions: Record<string, number> = {};
    playersList.forEach(p => {
      positions[p.posicion] = (positions[p.posicion] || 0) + 1;
    });
    const posChartData = Object.entries(positions).map(([name, value]) => ({ name, value }));
    setPositionData(posChartData);

    // 2. Fetch Matches & Normalize Minutes according to official Category Duration (Infantil: 70', Cadete: 80', Juvenil/Senior: 90')
    const matchDuration = getCategoryMatchDuration(selectedTeam);
    const matchesKey = `team_matches_${selectedTeam}`;
    const deletedIds = getDeletedMatchIdsForTeam(selectedTeam);
    const savedMatches = localStorage.getItem(matchesKey);
    let matchesList: Match[] = savedMatches ? JSON.parse(savedMatches) : [];
    matchesList = matchesList.filter((m) => !isMatchMarkedDeleted(m, deletedIds));
    
    let matchesUpdated = false;
    matchesList = matchesList.map(m => {
      const norm = normalizeMatchMinutesForTeam(m, selectedTeam);
      if (norm !== m) matchesUpdated = true;
      return norm;
    });
    if (matchesUpdated) {
      try {
        localStorage.setItem(matchesKey, JSON.stringify(matchesList));
      } catch {}
    }
    setRawMatchesList(matchesList as ClubMatchInput[]);
    
    // Consider games that are Finalized or have any live/scoreboard/team stats recorded
    const gamesWithData = matchesList.filter(m => 
      m.estado === 'Finalizado' || 
      (m.goles_favor ?? 0) > 0 ||
      (m.goles_contra ?? 0) > 0 ||
      Boolean(m.estadisticas?.has_live_stats) ||
      (m.estadisticas?.jugadoras_stats && m.estadisticas.jugadoras_stats.length > 0) ||
      (m.estadisticas?.totales_equipo && Object.values(m.estadisticas.totales_equipo).some(v => Number(v) > 0))
    );
    setFinishedMatchesCount(gamesWithData.length);

    const goalsChartData = gamesWithData.map((m, i) => ({
      name: `P${i + 1} (${m.rival.substring(0, 6)})`,
      GolesFavor: m.goles_favor ?? (m.estadisticas?.totales_equipo?.goles_favor ?? 0),
      GolesContra: m.goles_contra ?? (m.estadisticas?.totales_equipo?.goles_contra ?? 0)
    })).reverse();
    setMatchData(goalsChartData);

    // Match stats timeline (Recuperaciones, Perdidas, Corners, Faltas)
    const statsTimelineData = gamesWithData.map((m, i) => {
      const stats = m.estadisticas?.jugadoras_stats || [];
      const rec = m.estadisticas?.totales_equipo?.recuperaciones_balon ?? stats.reduce((a, b) => a + (b.recuperaciones_balon || 0), 0);
      const per = m.estadisticas?.totales_equipo?.perdidas_balon ?? stats.reduce((a, b) => a + (b.perdidas_balon || 0), 0);
      const cf = m.estadisticas?.totales_equipo?.corners_favor ?? stats.reduce((a, b) => a + (b.corners_favor || 0), 0);
      const cc = m.estadisticas?.totales_equipo?.corners_contra ?? stats.reduce((a, b) => a + (b.corners_contra || 0), 0);
      const ff = m.estadisticas?.totales_equipo?.faltas_favor ?? stats.reduce((a, b) => a + (b.faltas_favor || 0), 0);
      const fc = m.estadisticas?.totales_equipo?.faltas_contra ?? stats.reduce((a, b) => a + (b.faltas_contra || 0), 0);

      return {
        name: `P${i + 1} (${m.rival.substring(0, 5)})`,
        Recuperaciones: rec,
        Perdidas: per,
        CornersFavor: cf,
        CornersContra: cc,
        FaltasFavor: ff,
        FaltasContra: fc
      };
    }).reverse();
    setMatchStatsTimeline(statsTimelineData);

    // Accumulate player-specific detailed stats
    const accumulatedStats: Record<string, AggregatedPlayerStat> = {};

    // Initialize with all current roster players
    playersList.forEach(p => {
      accumulatedStats[p.id] = {
        id: p.id,
        nombre: p.nombre,
        apellidos: p.apellidos,
        dorsal: p.dorsal,
        posicion: p.posicion,
        partidosJugados: 0,
        titularidades: 0,
        minutos: 0,
        goles: 0,
        asistencias: 0,
        goles_encajados: 0,
        recuperaciones: 0,
        perdidas: 0,
        balanceBalon: 0,
        amarillas: 0,
        rojas: 0,
        corners_favor: 0,
        corners_contra: 0,
        faltas_favor: 0,
        faltas_contra: 0
      };
    });

    let teamRecuperaciones = 0;
    let teamPerdidas = 0;
    let teamCornersFavor = 0;
    let teamCornersContra = 0;
    let teamFaltasFavor = 0;
    let teamFaltasContra = 0;
    let teamAmarillas = 0;
    let teamRojas = 0;
    let teamAsistencias = 0;
    let totalGoalsScored = 0;
    let totalGoalsConceded = 0;

    // Populate from finished match stats
    gamesWithData.forEach(m => {
      const matchGolesF = m.goles_favor ?? (m.estadisticas?.totales_equipo?.goles_favor ?? 0);
      const matchGolesC = m.goles_contra ?? (m.estadisticas?.totales_equipo?.goles_contra ?? 0);
      totalGoalsScored += matchGolesF;
      totalGoalsConceded += matchGolesC;

      const statsArr = Array.isArray(m.estadisticas?.jugadoras_stats) ? m.estadisticas!.jugadoras_stats : [];
      const sumRec = statsArr.reduce((a: number, b: any) => a + (b.recuperaciones_balon || 0), 0);
      const sumPer = statsArr.reduce((a: number, b: any) => a + (b.perdidas_balon || 0), 0);
      const sumCF = statsArr.reduce((a: number, b: any) => a + (b.corners_favor || 0), 0);
      const sumCC = statsArr.reduce((a: number, b: any) => a + (b.corners_contra || 0), 0);
      const sumFF = statsArr.reduce((a: number, b: any) => a + (b.faltas_favor || 0), 0);
      const sumFC = statsArr.reduce((a: number, b: any) => a + (b.faltas_contra || 0), 0);
      const sumTA = statsArr.reduce((a: number, b: any) => a + (b.tarjetas_amarillas || 0), 0);
      const sumTR = statsArr.reduce((a: number, b: any) => a + (b.tarjetas_rojas || 0), 0);
      const sumAsist = statsArr.reduce((a: number, b: any) => a + (b.asistencias || 0), 0);

      const teamTotals = m.estadisticas?.totales_equipo;
      teamRecuperaciones += Math.max(teamTotals?.recuperaciones_balon || 0, sumRec);
      teamPerdidas += Math.max(teamTotals?.perdidas_balon || 0, sumPer);
      teamCornersFavor += Math.max(teamTotals?.corners_favor || 0, sumCF);
      teamCornersContra += Math.max(teamTotals?.corners_contra || 0, sumCC);
      teamFaltasFavor += Math.max(teamTotals?.faltas_favor || 0, sumFF);
      teamFaltasContra += Math.max(teamTotals?.faltas_contra || 0, sumFC);
      teamAmarillas += Math.max(teamTotals?.tarjetas_amarillas || 0, sumTA);
      teamRojas += Math.max(teamTotals?.tarjetas_rojas || 0, sumTR);
      teamAsistencias += Math.max(teamTotals?.asistencias || 0, sumAsist);

      const stats = m.estadisticas?.jugadoras_stats;
      if (stats && Array.isArray(stats)) {
        stats.forEach((st: MatchPlayerStat) => {
          let targetKey = st.playerId;
          if (!accumulatedStats[targetKey]) {
            const cleanStNombre = (st.nombre || '').trim().toLowerCase();
            const cleanStApellidos = (st.apellidos || '').trim().toLowerCase();
            const foundKey = Object.keys(accumulatedStats).find(k => {
              const p = accumulatedStats[k];
              const pNombre = (p.nombre || '').trim().toLowerCase();
              const pApellidos = (p.apellidos || '').trim().toLowerCase();
              if (pNombre && cleanStNombre && pNombre === cleanStNombre) {
                if (!cleanStApellidos || !pApellidos || pApellidos === cleanStApellidos) return true;
              }
              if (p.dorsal && st.dorsal && String(p.dorsal) === String(st.dorsal)) return true;
              return false;
            });

            if (foundKey) {
              targetKey = foundKey;
            } else {
              accumulatedStats[targetKey] = {
                id: st.playerId,
                nombre: st.nombre || 'Jugador',
                apellidos: st.apellidos || '',
                dorsal: st.dorsal || '',
                posicion: st.posicion || 'Campo',
                partidosJugados: 0,
                titularidades: 0,
                minutos: 0,
                goles: 0,
                asistencias: 0,
                goles_encajados: 0,
                recuperaciones: 0,
                perdidas: 0,
                balanceBalon: 0,
                amarillas: 0,
                rojas: 0,
                corners_favor: 0,
                corners_contra: 0,
                faltas_favor: 0,
                faltas_contra: 0
              };
            }
          }

          const pStat = accumulatedStats[targetKey];
          if ((st.minutos && st.minutos > 0) || st.titular || st.suplente) {
            pStat.partidosJugados += 1;
          }
          if (st.titular) {
            pStat.titularidades += 1;
          }
          let effectiveMins = st.minutos || 0;
          if (effectiveMins > matchDuration.totalMinutes) {
            effectiveMins = matchDuration.totalMinutes;
          } else if (st.titular && !st.suplente && (effectiveMins === 80 || effectiveMins === 90) && matchDuration.totalMinutes < effectiveMins) {
            effectiveMins = matchDuration.totalMinutes;
          }
          pStat.minutos += effectiveMins;
          pStat.goles += st.goles_metidos || 0;
          pStat.asistencias += st.asistencias || 0;
          pStat.goles_encajados += st.goles_encajados || 0;
          pStat.recuperaciones += st.recuperaciones_balon || 0;
          pStat.perdidas += st.perdidas_balon || 0;
          pStat.balanceBalon = pStat.recuperaciones - pStat.perdidas;
          pStat.amarillas += st.tarjetas_amarillas || 0;
          pStat.rojas += st.tarjetas_rojas || 0;
          pStat.corners_favor += st.corners_favor || 0;
          pStat.corners_contra += st.corners_contra || 0;
          pStat.faltas_favor += st.faltas_favor || 0;
          pStat.faltas_contra += st.faltas_contra || 0;
        });
      }
    });

    // Merge Official Referee Match Reports (Actas RFFM) + RFFM IndexedDB Player Stats via Single Source of Truth
    const teamActasDb = getTeamActasData(selectedTeam);
    const teamCompConfig = getTeamCompetitionConfig(selectedTeam);
    const playerStatsCache = resolveTeamPlayerStatsCacheForClubTeam(selectedTeam, teamCompConfig);

    const unifiedMatrix = buildPlayerMinutesMatrix({
      teamName: selectedTeam,
      playersList,
      matchesList: matchesList as ClubMatchInput[],
      competitionConfig: teamCompConfig,
      playerStatsCache,
      actasDb: teamActasDb,
      temporadaFilter: 'TODAS',
    });

    if (unifiedMatrix.columns.length > gamesWithData.length) {
      setFinishedMatchesCount(unifiedMatrix.columns.length);
    }

    const matchedActaKeys = new Set<string>();

    Object.keys(accumulatedStats).forEach(key => {
      const p = accumulatedStats[key];
      const actaStats = getPlayerActaStats(selectedTeam, p);
      if (actaStats) {
        matchedActaKeys.add(actaStats.nombreCompleto);
        p.amarillas = Math.max(p.amarillas, actaStats.amarillas);
        p.rojas = Math.max(p.rojas, actaStats.rojas);
        p.goles = Math.max(p.goles, actaStats.goles);
        p.partidosJugados = Math.max(p.partidosJugados, actaStats.convocatorias);
        p.titularidades = Math.max(p.titularidades, actaStats.titularidades);
        p.estaSancionado = actaStats.estaSancionado;
        p.partidosSancion = actaStats.partidosSancion;
        p.motivoSancion = actaStats.motivoSancion;
        p.esApercibido = actaStats.esApercibido;
      }
    });

    // Align master stats with unified single-source matrix rows (guarantees sum(jornadas) === total)
    unifiedMatrix.rows.forEach((uRow) => {
      const existing = accumulatedStats[uRow.playerId];
      if (existing) {
        existing.minutos = uRow.totalMinutos;
        existing.partidosJugados = Math.max(existing.partidosJugados, uRow.partidosDisputados);
        existing.titularidades = Math.max(existing.titularidades, uRow.titularidades);
        existing.goles = Math.max(existing.goles, uRow.goles);
        existing.amarillas = Math.max(existing.amarillas, uRow.amarillas);
        existing.rojas = Math.max(existing.rojas, uRow.rojas);
        if (uRow.estaSancionado !== undefined) existing.estaSancionado = uRow.estaSancionado;
        if (uRow.partidosSancion !== undefined) existing.partidosSancion = uRow.partidosSancion;
        if (uRow.motivoSancion !== undefined) existing.motivoSancion = uRow.motivoSancion;
        if (uRow.esApercibido !== undefined) existing.esApercibido = uRow.esApercibido;
      } else {
        accumulatedStats[uRow.playerId] = {
          id: uRow.playerId,
          nombre: uRow.nombre,
          apellidos: uRow.apellidos,
          dorsal: uRow.dorsal,
          posicion: uRow.posicion || 'Campo',
          partidosJugados: uRow.partidosDisputados,
          titularidades: uRow.titularidades,
          minutos: uRow.totalMinutos,
          goles: uRow.goles,
          asistencias: uRow.asistencias,
          goles_encajados: uRow.golesEncajados,
          recuperaciones: uRow.recuperaciones,
          perdidas: uRow.perdidas,
          balanceBalon: uRow.recuperaciones - uRow.perdidas,
          amarillas: uRow.amarillas,
          rojas: uRow.rojas,
          corners_favor: uRow.cornersFavor,
          corners_contra: uRow.cornersContra,
          faltas_favor: uRow.faltasFavor,
          faltas_contra: uRow.faltasContra,
          estaSancionado: uRow.estaSancionado,
          partidosSancion: uRow.partidosSancion,
          motivoSancion: uRow.motivoSancion,
          esApercibido: uRow.esApercibido,
        };
      }
    });

    const accumulatedList = Object.values(accumulatedStats);
    setMasterPlayerStats(accumulatedList);

    // Filter, sort and map for minutes played chart using the EXACT same unified single source of truth
    const minChartData = unifiedMatrix.rows
      .map((uRow) => ({
        id: uRow.playerId,
        name: uRow.displayName,
        nombre: uRow.nombre,
        apellidos: uRow.apellidos,
        fullName: uRow.fullName,
        dorsal: uRow.dorsal,
        posicion: uRow.posicion || 'Campo',
        partidosJugados: uRow.partidosDisputados,
        titularidades: uRow.titularidades,
        Minutos: uRow.totalMinutos,
      }))
      .sort((a, b) => b.Minutos - a.Minutos || (parseInt(a.dorsal) || 99) - (parseInt(b.dorsal) || 99));
    setPlayerMinutesData(minChartData);

    // Rankings
    setGoalscorers(accumulatedList.filter(p => p.goles > 0).sort((a, b) => b.goles - a.goles));
    setTopAssists(accumulatedList.filter(p => p.asistencias > 0).sort((a, b) => b.asistencias - a.asistencias));
    setTopRecuperadoras(accumulatedList.filter(p => p.recuperaciones > 0).sort((a, b) => b.recuperaciones - a.recuperaciones));
    setTopPerdidas(accumulatedList.filter(p => p.perdidas > 0).sort((a, b) => b.perdidas - a.perdidas));
    setCardsData(accumulatedList.filter(p => p.amarillas > 0 || p.rojas > 0).sort((a, b) => (b.amarillas + b.rojas * 2) - (a.amarillas + a.rojas * 2)));
    setGoalkeepersConceded(accumulatedList.filter(p => p.posicion === 'PORTERO').sort((a, b) => a.goles_encajados - b.goles_encajados));
    
    // 3. Fetch Sessions (Attendance) using unified training attendance rules
    const sessionsKey = `team_sessions_${selectedTeam}`;
    const savedSessions = localStorage.getItem(sessionsKey);
    let sessionsList: any[] = [];
    try {
      const parsed = savedSessions ? JSON.parse(savedSessions) : [];
      sessionsList = Array.isArray(parsed) ? parsed : [];
    } catch {
      sessionsList = [];
    }

    const {
      attendanceData: attChartData,
      overallAttendanceRate: attendanceRate,
      sessionTrendData: trend,
      playerAttendanceRank: playerAttendanceRankList,
    } = computeTeamTrainingAttendanceSummary(sessionsList, playersList, selectedTeam);

    setAttendanceData(attChartData);
    setSessionTrendData(trend);
    setPlayerAttendanceRank(playerAttendanceRankList);

    // Match participation ranking
    const matchParticipationMap: Record<string, { nombre: string; total: number; played: number }> = {};
    playersList.forEach(p => {
      matchParticipationMap[p.id] = { nombre: p.nombre + ' ' + (p.apellidos ? p.apellidos.substring(0, 1) + '.' : ''), total: gamesWithData.length, played: 0 };
    });

    gamesWithData.forEach(m => {
      const stats = m.estadisticas?.jugadoras_stats;
      if (stats && Array.isArray(stats)) {
        stats.forEach((st: any) => {
          if (matchParticipationMap[st.playerId]) {
            if ((st.minutos && st.minutos > 0) || st.titular || st.suplente) {
              matchParticipationMap[st.playerId].played += 1;
            }
          }
        });
      }
    });

    const playerMatchRankList = Object.values(matchParticipationMap)
      .map(st => ({
        name: st.nombre,
        Participacion: st.total > 0 ? Math.round((st.played / st.total) * 100) : 0
      }))
      .sort((a, b) => b.Participacion - a.Participacion);
    setPlayerMatchParticipationRank(playerMatchRankList);

    const sumMatchPart = playerMatchRankList.reduce((acc, curr) => acc + curr.Participacion, 0);
    const avgMatchParticipation = playerMatchRankList.length > 0 ? Math.round(sumMatchPart / playerMatchRankList.length) : 0;

    // Fallback/reconcile team-level goals & cards with live RFFM standings/actas
    const rffmMyTeam = (teamCompConfig.rivals || []).find(r => r.isMyTeam);
    const rffmActasList = teamActasDb.actas || [];
    const rffmAmarillas = accumulatedList.reduce((acc, p) => acc + (p.amarillas || 0), 0);
    const rffmRojas = accumulatedList.reduce((acc, p) => acc + (p.rojas || 0), 0);

    let effectiveGamesCount = gamesWithData.length;
    let effectiveGoalsScored = totalGoalsScored;
    let effectiveGoalsConceded = totalGoalsConceded;

    if (effectiveGamesCount === 0 && (rffmMyTeam?.matchesPlayed || rffmActasList.length > 0)) {
      effectiveGamesCount = rffmMyTeam?.matchesPlayed || rffmActasList.length;
      effectiveGoalsScored = rffmMyTeam?.goalsFor ?? 0;
      effectiveGoalsConceded = rffmMyTeam?.goalsAgainst ?? 0;
      setFinishedMatchesCount(effectiveGamesCount);

      if (rffmActasList.length > 0) {
        const myTeamNorm = (rffmMyTeam?.name || selectedTeam).toUpperCase();
        const rffmGoalsChart = rffmActasList.map((a) => {
          const isLocal = a.local.toUpperCase().includes('AFE') || a.local.toUpperCase().includes(myTeamNorm);
          const rivalName = isLocal ? a.visitante : a.local;
          const gf = isLocal ? a.golesLocal : a.golesVisitante;
          const gc = isLocal ? a.golesVisitante : a.golesLocal;
          if (!rffmMyTeam && effectiveGoalsScored === 0 && effectiveGoalsConceded === 0) {
            effectiveGoalsScored += gf;
            effectiveGoalsConceded += gc;
          }
          return {
            name: `J${a.jornada} (${(rivalName || 'Rival').substring(0, 6)})`,
            GolesFavor: gf,
            GolesContra: gc
          };
        });
        setMatchData(rffmGoalsChart);
      }
    }

    setOverallStats({
      avgGoalsScored: effectiveGamesCount > 0 ? parseFloat((effectiveGoalsScored / effectiveGamesCount).toFixed(1)) : 0,
      avgGoalsConceded: effectiveGamesCount > 0 ? parseFloat((effectiveGoalsConceded / effectiveGamesCount).toFixed(1)) : 0,
      totalGoalsScored: effectiveGoalsScored,
      totalGoalsConceded: effectiveGoalsConceded,
      totalAsistencias: teamAsistencias,
      totalRecuperaciones: teamRecuperaciones,
      totalPerdidas: teamPerdidas,
      totalCornersFavor: teamCornersFavor,
      totalCornersContra: teamCornersContra,
      totalFaltasFavor: teamFaltasFavor,
      totalFaltasContra: teamFaltasContra,
      totalAmarillas: Math.max(teamAmarillas, rffmAmarillas),
      totalRojas: Math.max(teamRojas, rffmRojas),
      attendanceRate,
      totalGames: effectiveGamesCount,
      matchParticipationRate: avgMatchParticipation
    });
    setMatrixRevision(r => r + 1);
  };

  useEffect(() => {
    migrateAllStoredMatches();
    loadAllData();
    ensureScoutingPlayersHydrated().catch(() => []);
    hydrateCompetitionMatchesFromIndexedDb()
      .then((res) => {
        if (res.hydratedCount > 0) loadAllData();
      })
      .catch(() => {});
    hydrateRffmPlayerStatsFromIndexedDb()
      .then((res) => {
        if (res.hydratedCount > 0) loadAllData();
      })
      .catch(() => {});

    const syncCloudMatches = async () => {
      if (!isFirebaseAuthReady()) return;
      try {
        const cloudMatches = (await fetchTeamMatchesFromFirestore(selectedTeam)) || [];
        const matchesKey = `team_matches_${selectedTeam}`;
        const localRaw = localStorage.getItem(matchesKey);
        const localList = localRaw ? JSON.parse(localRaw) : [];
        const deletedIds = getDeletedMatchIdsForTeam(selectedTeam);
        const merged = mergeMatchRecords(
          cloudMatches,
          Array.isArray(localList) ? localList : [],
          deletedIds
        );
        if (merged.length > 0 || localRaw !== null) {
          try {
            localStorage.setItem(matchesKey, JSON.stringify(merged));
          } catch {}
          loadAllData();
        }
        const toBackfill = findMatchesNeedingCloudSync(merged, cloudMatches);
        if (toBackfill.length > 0) {
          upsertTeamMatchesToFirestore(toBackfill, selectedTeam).catch(() => {});
        }
      } catch (err) {
        console.warn('Could not sync cloud matches in Estadisticas:', err);
      }
    };

    syncCloudMatches();

    const unsubLive = subscribeToTeamMatchesFromFirestore(selectedTeam, (liveCloudMatches) => {
      const matchesKey = `team_matches_${selectedTeam}`;
      const localRaw = localStorage.getItem(matchesKey);
      const localList = localRaw ? JSON.parse(localRaw) : [];
      const deletedIds = getDeletedMatchIdsForTeam(selectedTeam);
      const merged = mergeMatchRecords(
        liveCloudMatches,
        Array.isArray(localList) ? localList : [],
        deletedIds
      );
      try {
        localStorage.setItem(matchesKey, JSON.stringify(merged));
      } catch {}
      loadAllData();
    });

    const handleUpdate = () => {
      loadAllData();
    };
    const handleFbAuthReady = () => {
      syncCloudMatches();
    };

    window.addEventListener('storage', handleUpdate);
    window.addEventListener('session-updated', handleUpdate);
    window.addEventListener('lapoveda_matches_updated', handleUpdate);
    window.addEventListener('lapoveda_firebase_auth_ready', handleFbAuthReady);
    window.addEventListener(ACTAS_DATA_UPDATED, handleUpdate);
    window.addEventListener(COMPETITION_UPDATED_EVENT, handleUpdate);
    window.addEventListener(SCOUTING_PLAYERS_UPDATED_EVENT, handleUpdate);
    window.addEventListener(PLAYER_STATS_UPDATED_EVENT, handleUpdate);
    return () => {
      unsubLive();
      window.removeEventListener('storage', handleUpdate);
      window.removeEventListener('session-updated', handleUpdate);
      window.removeEventListener('lapoveda_matches_updated', handleUpdate);
      window.removeEventListener('lapoveda_firebase_auth_ready', handleFbAuthReady);
      window.removeEventListener(ACTAS_DATA_UPDATED, handleUpdate);
      window.removeEventListener(COMPETITION_UPDATED_EVENT, handleUpdate);
      window.removeEventListener(SCOUTING_PLAYERS_UPDATED_EVENT, handleUpdate);
      window.removeEventListener(PLAYER_STATS_UPDATED_EVENT, handleUpdate);
    };
  }, [selectedTeam, actasVersion]);

  // Reset team-scoped matrix filters cleanly when changing active team
  useEffect(() => {
    setMatrixTemporada('TODAS');
    setMatrixJornadaFilterMode('all');
    setMatrixSpecificJornadaKey('TODAS');
    setMatrixPlayerSearch('');
    setEvolutionSelectedIds([]);
  }, [selectedTeam]);

  const { allSeasonMatrix, filteredMatrix } = useMemo(() => {
    const teamActasDb = getTeamActasData(selectedTeam);
    const teamCompConfig = getTeamCompetitionConfig(selectedTeam);
    const playerStatsCache = resolveTeamPlayerStatsCacheForClubTeam(selectedTeam, teamCompConfig);

    const baseMatrix = buildPlayerMinutesMatrix({
      teamName: selectedTeam,
      playersList: rawPlayersList,
      matchesList: rawMatchesList,
      competitionConfig: teamCompConfig,
      playerStatsCache,
      actasDb: teamActasDb,
      temporadaFilter: matrixTemporada,
    });

    let activeMatrix = baseMatrix;
    if (matrixJornadaFilterMode === 'last5' && baseMatrix.columns.length > 5) {
      const total = baseMatrix.columns.length;
      activeMatrix = buildPlayerMinutesMatrix({
        teamName: selectedTeam,
        playersList: rawPlayersList,
        matchesList: rawMatchesList,
        competitionConfig: teamCompConfig,
        playerStatsCache,
        actasDb: teamActasDb,
        temporadaFilter: matrixTemporada,
        jornadaRange: { from: total - 4, to: total },
      });
    } else if (matrixJornadaFilterMode === 'range') {
      activeMatrix = buildPlayerMinutesMatrix({
        teamName: selectedTeam,
        playersList: rawPlayersList,
        matchesList: rawMatchesList,
        competitionConfig: teamCompConfig,
        playerStatsCache,
        actasDb: teamActasDb,
        temporadaFilter: matrixTemporada,
        jornadaRange: { from: matrixJornadaFrom, to: matrixJornadaTo },
      });
    } else if (
      matrixJornadaFilterMode === 'single' &&
      matrixSpecificJornadaKey &&
      matrixSpecificJornadaKey !== 'TODAS'
    ) {
      activeMatrix = buildPlayerMinutesMatrix({
        teamName: selectedTeam,
        playersList: rawPlayersList,
        matchesList: rawMatchesList,
        competitionConfig: teamCompConfig,
        playerStatsCache,
        actasDb: teamActasDb,
        temporadaFilter: matrixTemporada,
        specificJornadaKey: matrixSpecificJornadaKey,
      });
    }

    return {
      allSeasonMatrix: baseMatrix,
      filteredMatrix: activeMatrix,
    };
  }, [
    selectedTeam,
    rawPlayersList,
    rawMatchesList,
    matrixTemporada,
    matrixJornadaFilterMode,
    matrixJornadaFrom,
    matrixJornadaTo,
    matrixSpecificJornadaKey,
    actasVersion,
    finishedMatchesCount,
    matrixRevision,
  ]);

  const handleToggleMatrixSort = (target: MatrixSortTarget) => {
    const isSame =
      target.type === matrixSortTarget.type &&
      (target.type !== 'jornada' ||
        (matrixSortTarget.type === 'jornada' &&
          target.matchKey === matrixSortTarget.matchKey));

    if (isSame) {
      setMatrixSortDirection((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setMatrixSortTarget(target);
      setMatrixSortDirection(target.type === 'name' ? 'asc' : 'desc');
    }
  };

  const persistUpdatedMatchToTeamStore = async (stampedMatch: ClubMatchInput) => {
    const matchesKey = `team_matches_${selectedTeam}`;
    const targetId = sanitizeFirestoreId(stampedMatch.id);
    const savedRaw = localStorage.getItem(matchesKey);
    const currentList: ClubMatchInput[] = savedRaw ? JSON.parse(savedRaw) : [...rawMatchesList];
    const exists = currentList.some(
      (m) => sanitizeFirestoreId(m.id) === targetId || m.id === stampedMatch.id
    );
    const nextList = exists
      ? currentList.map((m) =>
          sanitizeFirestoreId(m.id) === targetId || m.id === stampedMatch.id ? stampedMatch : m
        )
      : [stampedMatch, ...currentList];

    try {
      localStorage.setItem(matchesKey, JSON.stringify(nextList));
    } catch {}
    setRawMatchesList(nextList);
    window.dispatchEvent(new CustomEvent('lapoveda_matches_updated', { detail: { team: selectedTeam, match: stampedMatch } }));
    loadAllData();

    if (isFirebaseAuthReady()) {
      upsertTeamMatchesToFirestore([stampedMatch], selectedTeam).catch((err) => {
        console.warn('Could not sync match stats to Firestore:', err);
      });
    }
  };

  const handleSaveManualStatsFromEstadisticas = async (updatedMatch: any) => {
    const targetId = sanitizeFirestoreId(updatedMatch.id);
    const stampedMatch: ClubMatchInput = {
      ...updatedMatch,
      id: targetId,
      team: updatedMatch.team || selectedTeam,
      _updatedAtMs: Date.now(),
    };
    await persistUpdatedMatchToTeamStore(stampedMatch);
  };

  const handleResolveConflictChoice = async (
    conflict: MinutesConflictRecord,
    choice: ConflictResolutionChoice
  ) => {
    const col = allSeasonMatrix.columns.find((c) => c.matchKey === conflict.matchKey);
    const targetMatch = col?.clubMatch;
    if (!targetMatch) return;

    const prevControl = targetMatch.estadisticas?.minutos_control || {};
    const prevStatsArr = Array.isArray(targetMatch.estadisticas?.jugadoras_stats)
      ? [...targetMatch.estadisticas!.jugadoras_stats!]
      : [];

    const nextStatsArr =
      choice === 'use_rffm'
        ? prevStatsArr.map((st) =>
            st?.playerId === conflict.playerId ? { ...st, minutos: conflict.rffmMinutes } : st
          )
        : prevStatsArr;

    const stampedMatch: ClubMatchInput = {
      ...targetMatch,
      _updatedAtMs: Date.now(),
      estadisticas: {
        ...(targetMatch.estadisticas || {}),
        jugadoras_stats: nextStatsArr,
        minutos_control: {
          ...prevControl,
          resolutions: {
            ...(prevControl.resolutions || {}),
            [conflict.playerId]: {
              choice,
              rffmMinutesAtResolution: conflict.rffmMinutes,
              manualMinutesAtResolution: conflict.manualMinutes,
              updatedAtMs: Date.now(),
            },
          },
        },
      },
    };

    await persistUpdatedMatchToTeamStore(stampedMatch);
    toast.success(
      choice === 'keep_manual'
        ? `Mantenidos ${conflict.manualMinutes}' manuales para ${conflict.playerName}.`
        : `Aplicados ${conflict.rffmMinutes}' de la RFFM para ${conflict.playerName}.`
    );
  };

  const handleResolveAllConflictsChoice = async (
    conflicts: MinutesConflictRecord[],
    choice: ConflictResolutionChoice
  ) => {
    const byMatchKey = new Map<string, MinutesConflictRecord[]>();
    conflicts.forEach((c) => {
      const list = byMatchKey.get(c.matchKey) || [];
      list.push(c);
      byMatchKey.set(c.matchKey, list);
    });

    for (const [mKey, list] of byMatchKey.entries()) {
      const col = allSeasonMatrix.columns.find((c) => c.matchKey === mKey);
      const targetMatch = col?.clubMatch;
      if (!targetMatch) continue;

      const prevControl = targetMatch.estadisticas?.minutos_control || {};
      const nextResolutions = { ...(prevControl.resolutions || {}) };
      let nextStatsArr = Array.isArray(targetMatch.estadisticas?.jugadoras_stats)
        ? [...targetMatch.estadisticas!.jugadoras_stats!]
        : [];

      list.forEach((conflict) => {
        nextResolutions[conflict.playerId] = {
          choice,
          rffmMinutesAtResolution: conflict.rffmMinutes,
          manualMinutesAtResolution: conflict.manualMinutes,
          updatedAtMs: Date.now(),
        };
        if (choice === 'use_rffm') {
          nextStatsArr = nextStatsArr.map((st) =>
            st?.playerId === conflict.playerId ? { ...st, minutos: conflict.rffmMinutes } : st
          );
        }
      });

      await persistUpdatedMatchToTeamStore({
        ...targetMatch,
        _updatedAtMs: Date.now(),
        estadisticas: {
          ...(targetMatch.estadisticas || {}),
          jugadoras_stats: nextStatsArr,
          minutos_control: {
            ...prevControl,
            resolutions: nextResolutions,
          },
        },
      });
    }

    toast.success(
      choice === 'keep_manual'
        ? 'Se han mantenido todos los registros manuales.'
        : 'Se han aplicado los minutos oficiales RFFM en los conflictos revisados.'
    );
  };

  const handleExportMinutesExcel = (
    filteredRows: PlayerMinutesMatrixRow[],
    visibleCols: JornadaMatrixColumn[]
  ) => {
    try {
      const file = exportMinutesMatrixToExcel({
        teamName: selectedTeam,
        temporada: matrixTemporada,
        rows: filteredRows,
        columns: visibleCols,
      });
      toast.success(`Excel exportado: ${file}`);
    } catch (err) {
      console.error('Error exportando Excel de minutos:', err);
      toast.error('No se pudo generar el archivo Excel.');
    }
  };

  // Export table to CSV
  const handleExportCSV = () => {
    if (masterPlayerStats.length === 0) {
      toast.error('No hay datos para exportar');
      return;
    }

    const headers = ['Dorsal', 'Nombre', 'Apellidos', 'Posición', 'PJ', 'Titular', 'Minutos', 'Goles F', 'Asistencias', 'Goles C', 'Recuperaciones', 'Pérdidas', 'Balance', 'Amarillas', 'Rojas', 'Córners F', 'Córners C', 'Faltas F', 'Faltas C'];
    const rows = masterPlayerStats.map(p => [
      p.dorsal || '',
      `"${p.nombre}"`,
      `"${p.apellidos}"`,
      p.posicion,
      p.partidosJugados,
      p.titularidades,
      p.minutos,
      p.goles,
      p.asistencias,
      p.goles_encajados,
      p.recuperaciones,
      p.perdidas,
      p.balanceBalon,
      p.amarillas,
      p.rojas,
      p.corners_favor,
      p.corners_contra,
      p.faltas_favor,
      p.faltas_contra
    ]);

    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map(e => e.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `estadisticas_${selectedTeam.replace(/\s+/g, '_')}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    toast.success('Estadísticas exportadas a CSV con éxito');
  };

  // Sort handler
  const handleSort = (field: keyof AggregatedPlayerStat) => {
    if (sortField === field) {
      setSortDirection(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('desc');
    }
  };

  // Filtered & Sorted master table
  const filteredAndSortedPlayers = masterPlayerStats
    .filter(p => {
      const matchSearch = `${p.nombre} ${p.apellidos} ${p.dorsal}`.toLowerCase().includes(tableSearch.toLowerCase());
      const matchPos = tablePositionFilter === 'TODAS' || p.posicion === tablePositionFilter;
      return matchSearch && matchPos;
    })
    .sort((a, b) => {
      const valA = a[sortField];
      const valB = b[sortField];
      if (typeof valA === 'string' && typeof valB === 'string') {
        return sortDirection === 'asc' ? valA.localeCompare(valB) : valB.localeCompare(valA);
      }
      return sortDirection === 'asc' ? (Number(valA) - Number(valB)) : (Number(valB) - Number(valA));
    });

  const COLORS = ['#10b981', '#f59e0b', '#ef4444', '#a855f7', '#6366f1'];

  return (
    <div className="space-y-6">
      {/* Top Header & Team Selector */}
      <div className="flex flex-col sm:flex-row gap-4 items-center justify-between bg-slate-900/60 border border-slate-800 p-4 rounded-3xl shadow-xl">
        <div className="w-full sm:w-auto flex flex-wrap items-end gap-2.5">
          <div className="flex flex-col gap-1.5">
            <label className="text-[10px] text-slate-400 font-extrabold uppercase tracking-wider">Equipo Activo</label>
            <select 
              value={selectedTeam} 
              onChange={(e) => setSelectedTeam(e.target.value)}
              className="bg-slate-950 text-white font-bold text-sm border border-slate-800 rounded-xl px-4 py-2 focus:outline-none focus:border-cyan-500 transition-all cursor-pointer"
            >
              {CLUB_TEAMS.map(team => (
                <option key={team} value={team}>{team}</option>
              ))}
            </select>
          </div>
          <Button
            type="button"
            onClick={async () => {
              setIsSyncingActas(true);
              try {
                const res = await syncTeamWithFederationFull(selectedTeam);
                setActasVersion(v => v + 1);
                toast.success(`Estadísticas y actas de ${res.config.categoryName} (Jornada ${res.latestJornada}) actualizadas con la RFFM.`);
              } catch (err: any) {
                toast.error(err?.message || 'Error al actualizar con la RFFM.');
              } finally {
                setIsSyncingActas(false);
              }
            }}
            disabled={isSyncingActas}
            className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs uppercase px-3.5 py-2 h-9 rounded-xl flex items-center gap-1.5 shadow cursor-pointer"
            title="Actualizar estadísticas y actas oficiales desde la URL de la RFFM"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncingActas ? 'animate-spin' : ''}`} />
            <span>{isSyncingActas ? 'Actualizando...' : 'Actualizar con RFFM'}</span>
          </Button>
        </div>

        {/* Tab Navigation */}
        <div className="flex flex-wrap items-center gap-1.5 bg-slate-950/80 p-1.5 rounded-2xl border border-slate-800">
          <button
            onClick={() => setActiveTab('resumen')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-black uppercase transition-all flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'resumen'
                ? 'bg-blue-600 text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            <span>Resumen & KPIs</span>
          </button>

          <button
            onClick={() => setActiveTab('juego')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-black uppercase transition-all flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'juego'
                ? 'bg-cyan-600 text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <Zap className="w-3.5 h-3.5 text-cyan-200" />
            <span>Juego & Acciones</span>
          </button>

          <button
            onClick={() => setActiveTab('tabla')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-black uppercase transition-all flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'tabla'
                ? 'bg-indigo-600 text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <TableIcon className="w-3.5 h-3.5" />
            <span>Tabla de Jugadoras</span>
          </button>

          <button
            onClick={() => setActiveTab('asistencia')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-black uppercase transition-all flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'asistencia'
                ? 'bg-emerald-600 text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>Asistencias</span>
          </button>

          <button
            onClick={() => setActiveTab('actas_disciplina')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-black uppercase transition-all flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'actas_disciplina'
                ? 'bg-amber-600 text-white shadow-md'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5 text-amber-300" />
            <span>Actas & Disciplina RFFM</span>
          </button>
        </div>
      </div>

      {/* KPI Stats blocks (Always visible highlights) */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
        {/* KPI 1: Goles Favor */}
        <div className="bg-slate-900/40 border border-slate-900 p-4 rounded-2xl flex flex-col justify-between gap-1">
          <div className="flex items-center justify-between">
            <span className="text-[9px] text-slate-400 font-extrabold uppercase tracking-widest">Goles a Favor</span>
            <Target className="w-4 h-4 text-emerald-400" />
          </div>
          <div>
            <h4 className="text-2xl font-black text-emerald-400">{overallStats.totalGoalsScored}</h4>
            <p className="text-[9px] text-slate-500 font-semibold uppercase mt-0.5">{overallStats.avgGoalsScored} por partido</p>
          </div>
        </div>

        {/* KPI 2: Goles Contra */}
        <div className="bg-slate-900/40 border border-slate-900 p-4 rounded-2xl flex flex-col justify-between gap-1">
          <div className="flex items-center justify-between">
            <span className="text-[9px] text-slate-400 font-extrabold uppercase tracking-widest">Goles en Contra</span>
            <ShieldAlert className="w-4 h-4 text-red-400" />
          </div>
          <div>
            <h4 className="text-2xl font-black text-red-400">{overallStats.totalGoalsConceded}</h4>
            <p className="text-[9px] text-slate-500 font-semibold uppercase mt-0.5">{overallStats.avgGoalsConceded} por partido</p>
          </div>
        </div>

        {/* KPI 3: Recuperaciones */}
        <div className="bg-slate-900/40 border border-slate-900 p-4 rounded-2xl flex flex-col justify-between gap-1">
          <div className="flex items-center justify-between">
            <span className="text-[9px] text-slate-400 font-extrabold uppercase tracking-widest">Recuperaciones</span>
            <Zap className="w-4 h-4 text-cyan-400" />
          </div>
          <div>
            <h4 className="text-2xl font-black text-cyan-300">{overallStats.totalRecuperaciones}</h4>
            <p className="text-[9px] text-slate-500 font-semibold uppercase mt-0.5">Balones robados</p>
          </div>
        </div>

        {/* KPI 4: Pérdidas */}
        <div className="bg-slate-900/40 border border-slate-900 p-4 rounded-2xl flex flex-col justify-between gap-1">
          <div className="flex items-center justify-between">
            <span className="text-[9px] text-slate-400 font-extrabold uppercase tracking-widest">Pérdidas Balón</span>
            <AlertTriangle className="w-4 h-4 text-amber-400" />
          </div>
          <div>
            <h4 className="text-2xl font-black text-amber-300">{overallStats.totalPerdidas}</h4>
            <p className="text-[9px] text-slate-500 font-semibold uppercase mt-0.5">Total entregas perdidas</p>
          </div>
        </div>

        {/* KPI 5: Córners Favor / Contra */}
        <div className="bg-slate-900/40 border border-slate-900 p-4 rounded-2xl flex flex-col justify-between gap-1">
          <div className="flex items-center justify-between">
            <span className="text-[9px] text-slate-400 font-extrabold uppercase tracking-widest">Córners (F / C)</span>
            <Flag className="w-4 h-4 text-blue-400" />
          </div>
          <div>
            <h4 className="text-xl font-black text-white">
              <span className="text-blue-400">{overallStats.totalCornersFavor}</span>
              <span className="text-slate-600 mx-1">/</span>
              <span className="text-red-400">{overallStats.totalCornersContra}</span>
            </h4>
            <p className="text-[9px] text-slate-500 font-semibold uppercase mt-0.5">Saques de esquina</p>
          </div>
        </div>

        {/* KPI 6: Faltas Prov / Com */}
        <div className="bg-slate-900/40 border border-slate-900 p-4 rounded-2xl flex flex-col justify-between gap-1">
          <div className="flex items-center justify-between">
            <span className="text-[9px] text-slate-400 font-extrabold uppercase tracking-widest">Faltas (F / C)</span>
            <Shield className="w-4 h-4 text-purple-400" />
          </div>
          <div>
            <h4 className="text-xl font-black text-white">
              <span className="text-purple-400">{overallStats.totalFaltasFavor}</span>
              <span className="text-slate-600 mx-1">/</span>
              <span className="text-amber-400">{overallStats.totalFaltasContra}</span>
            </h4>
            <p className="text-[9px] text-slate-500 font-semibold uppercase mt-0.5">Provocadas / Cometidas</p>
          </div>
        </div>
      </div>

      {/* TAB 1: RESUMEN GENERAL & KPIS */}
      {activeTab === 'resumen' && (
        <div className="space-y-6">
          
          {/* Chart Destacado Full-Width: Minutos Jugados (Todos los jugadores visibles sin scroll) */}
          <div className="bg-slate-900/40 border border-slate-800/80 p-5 rounded-3xl space-y-4 shadow-xl">
            {(() => {
              let displayed = [...playerMinutesData];
              if (minutesFilterMode === 'con_minutos') {
                displayed = displayed.filter(p => p.Minutos > 0);
              } else if (minutesFilterMode === 'top10') {
                displayed = displayed.slice(0, 10);
              }
              const hasData = displayed.length > 0;

              return (
                <>
                  <div className="flex items-center justify-between flex-wrap gap-3">
                    <div className="flex items-center gap-2.5">
                      <div className="p-2 bg-emerald-500/10 border border-emerald-500/20 rounded-xl">
                        <Clock className="w-5 h-5 text-emerald-400" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <h5 className="font-extrabold text-sm text-white uppercase tracking-wider">
                            {selectedTeam.toUpperCase().includes('FEMENINO') ? 'Minutos Jugados por Jugadora' : 'Minutos Jugados por Jugador'}
                          </h5>
                          <span className="text-[10px] bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 px-2 py-0.5 rounded-full font-bold">
                            Toda la plantilla ({displayed.length} jugadores)
                          </span>
                        </div>
                        <p className="text-[10px] text-slate-400 font-medium">
                          Visualización completa sin scroll • Distribución oficial de minutos
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      {/* Filtros de jugadores */}
                      <div className="flex items-center bg-slate-950 p-0.5 rounded-xl border border-slate-800 text-[10px] font-bold">
                        <button
                          type="button"
                          onClick={() => setMinutesFilterMode('all')}
                          className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                            minutesFilterMode === 'all'
                              ? 'bg-emerald-600 text-white shadow-xs'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          Toda la plantilla ({playerMinutesData.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setMinutesFilterMode('con_minutos')}
                          className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                            minutesFilterMode === 'con_minutos'
                              ? 'bg-emerald-600 text-white shadow-xs'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          Con minutos ({playerMinutesData.filter(p => p.Minutos > 0).length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setMinutesFilterMode('top10')}
                          className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                            minutesFilterMode === 'top10'
                              ? 'bg-emerald-600 text-white shadow-xs'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          Top 10
                        </button>
                      </div>

                      {/* Selector de orientación: Columnas vs Barras */}
                      <div className="flex items-center bg-slate-950 p-0.5 rounded-xl border border-slate-800 text-[10px] font-bold">
                        <button
                          type="button"
                          onClick={() => setMinutesChartLayout('vertical')}
                          className={`px-2.5 py-1.5 rounded-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                            minutesChartLayout === 'vertical'
                              ? 'bg-blue-600 text-white shadow-xs'
                              : 'text-slate-400 hover:text-white'
                          }`}
                          title="Gráfico de columnas verticales sin scroll"
                        >
                          <BarChart3 className="w-3.5 h-3.5" />
                          <span>Columnas</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setMinutesChartLayout('horizontal')}
                          className={`px-2.5 py-1.5 rounded-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                            minutesChartLayout === 'horizontal'
                              ? 'bg-blue-600 text-white shadow-xs'
                              : 'text-slate-400 hover:text-white'
                          }`}
                          title="Gráfico de barras horizontales detalladas"
                        >
                          <TableIcon className="w-3.5 h-3.5" />
                          <span>Barras</span>
                        </button>
                      </div>

                      {/* Badge duración oficial */}
                      <div className="flex items-center gap-1.5 bg-emerald-950/60 border border-emerald-500/30 text-emerald-300 text-[10px] font-bold px-3 py-1.5 rounded-xl shadow-xs">
                        <span>
                          {matchDuration.categoryName}: {matchDuration.totalMinutes}'/partido ({matchDuration.partsLabel})
                          {finishedMatchesCount > 0 ? ` • Máx. (${finishedMatchesCount} partidos): ${finishedMatchesCount * matchDuration.totalMinutes}'` : ''}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="w-full text-xs pt-2">
                    {hasData ? (
                      <div className="w-full">
                        {minutesChartLayout === 'vertical' ? (
                          <div className="w-full h-[400px]">
                            <ResponsiveContainer width="100%" height="100%">
                              <BarChart 
                                data={displayed} 
                                margin={{ top: 25, right: 15, left: -10, bottom: 65 }}
                                barCategoryGap="12%"
                              >
                                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" vertical={false} />
                                <XAxis 
                                  dataKey="name" 
                                  stroke="#94a3b8" 
                                  angle={displayed.length > 10 ? -45 : 0} 
                                  textAnchor={displayed.length > 10 ? "end" : "middle"} 
                                  interval={0} 
                                  height={displayed.length > 10 ? 65 : 30}
                                  tick={{ fontSize: displayed.length > 18 ? 8.5 : 9.5, fontWeight: 700 }}
                                />
                                <YAxis 
                                  stroke="#94a3b8" 
                                  allowDecimals={false} 
                                  tick={{ fontSize: 10 }}
                                  domain={[0, (dataMax: number) => {
                                    const maxExpected = finishedMatchesCount > 0 ? finishedMatchesCount * matchDuration.totalMinutes : matchDuration.totalMinutes;
                                    return Math.max(dataMax, maxExpected);
                                  }]}
                                />
                                <Tooltip 
                                  contentStyle={{ 
                                    backgroundColor: '#0f172a', 
                                    borderColor: '#1e293b', 
                                    borderRadius: '12px',
                                    boxShadow: '0 10px 25px -5px rgba(0,0,0,0.5)'
                                  }} 
                                  formatter={(val: any, _name: any, item: any) => [
                                    `${val} minutos jugados (${item?.payload?.partidosJugados || 0} partidos, ${item?.payload?.titularidades || 0} de titular)`,
                                    item?.payload?.fullName || 'Jugador'
                                  ]}
                                />
                                <Bar 
                                  dataKey="Minutos" 
                                  fill="#10b981" 
                                  radius={[6, 6, 0, 0]} 
                                  name="Minutos" 
                                  minPointSize={6}
                                  maxBarSize={45}
                                >
                                  <LabelList 
                                    dataKey="Minutos" 
                                    position="top" 
                                    fill="#6ee7b7" 
                                    fontSize={displayed.length > 18 ? 8 : 9} 
                                    fontWeight={800} 
                                    formatter={(val: any) => `${val}'`} 
                                  />
                                </Bar>
                              </BarChart>
                            </ResponsiveContainer>
                          </div>
                        ) : (
                          <div style={{ height: `${Math.max(380, displayed.length * 30)}px` }} className="w-full">
                            <ResponsiveContainer width="100%" height="100%">
                              <BarChart 
                                layout="vertical"
                                data={displayed} 
                                margin={{ top: 15, right: 45, left: 20, bottom: 15 }}
                                barCategoryGap="16%"
                              >
                                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" horizontal={false} />
                                <XAxis 
                                  type="number"
                                  stroke="#94a3b8" 
                                  allowDecimals={false} 
                                  tick={{ fontSize: 10 }}
                                  domain={[0, (dataMax: number) => {
                                    const maxExpected = finishedMatchesCount > 0 ? finishedMatchesCount * matchDuration.totalMinutes : matchDuration.totalMinutes;
                                    return Math.max(dataMax, maxExpected);
                                  }]}
                                />
                                <YAxis 
                                  type="category"
                                  dataKey="name" 
                                  stroke="#94a3b8" 
                                  width={130}
                                  tick={{ fontSize: 10, fontWeight: 700 }}
                                />
                                <Tooltip 
                                  contentStyle={{ 
                                    backgroundColor: '#0f172a', 
                                    borderColor: '#1e293b', 
                                    borderRadius: '12px',
                                    boxShadow: '0 10px 25px -5px rgba(0,0,0,0.5)'
                                  }} 
                                  formatter={(val: any, _name: any, item: any) => [
                                    `${val} minutos jugados (${item?.payload?.partidosJugados || 0} partidos, ${item?.payload?.titularidades || 0} de titular)`,
                                    item?.payload?.fullName || 'Jugador'
                                  ]}
                                />
                                <Bar 
                                  dataKey="Minutos" 
                                  fill="#10b981" 
                                  radius={[0, 6, 6, 0]} 
                                  name="Minutos" 
                                  minPointSize={6}
                                  maxBarSize={22}
                                >
                                  <LabelList 
                                    dataKey="Minutos" 
                                    position="right" 
                                    fill="#6ee7b7" 
                                    fontSize={10} 
                                    fontWeight={800} 
                                    formatter={(val: any) => `${val}'`} 
                                  />
                                </Bar>
                              </BarChart>
                            </ResponsiveContainer>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="h-48 flex items-center justify-center text-slate-600 font-semibold uppercase text-center p-4 border border-dashed border-slate-800 rounded-2xl">
                        No hay registros de plantilla o minutos jugados aún
                      </div>
                    )}
                  </div>
                </>
              );
            })()}
          </div>

          {/* NUEVA SECCIÓN: Desglose de Minutos Jugados por Jornada (Matriz + Filtros + Excel) */}
          <PlayerMinutesMatrixSection
            matrix={filteredMatrix}
            selectedTeam={selectedTeam}
            onChangeTeam={setSelectedTeam}
            selectedTemporada={matrixTemporada}
            onChangeTemporada={setMatrixTemporada}
            jornadaFilterMode={matrixJornadaFilterMode}
            onChangeJornadaFilterMode={(mode) => {
              setMatrixJornadaFilterMode(mode);
              if (mode === 'range' && allSeasonMatrix.columns.length > 0) {
                setMatrixJornadaFrom(1);
                setMatrixJornadaTo(allSeasonMatrix.columns.length);
              }
            }}
            jornadaFrom={matrixJornadaFrom}
            onChangeJornadaFrom={setMatrixJornadaFrom}
            jornadaTo={matrixJornadaTo}
            onChangeJornadaTo={setMatrixJornadaTo}
            specificJornadaKey={matrixSpecificJornadaKey}
            onChangeSpecificJornadaKey={setMatrixSpecificJornadaKey}
            allAvailableColumns={allSeasonMatrix.columns}
            playerSearch={matrixPlayerSearch}
            onChangePlayerSearch={setMatrixPlayerSearch}
            onlyWithMinutes={matrixOnlyWithMinutes}
            onChangeOnlyWithMinutes={setMatrixOnlyWithMinutes}
            sortTarget={matrixSortTarget}
            sortDirection={matrixSortDirection}
            onToggleSort={handleToggleMatrixSort}
            onExportExcel={handleExportMinutesExcel}
            onOpenManualStats={(col) =>
              setEditingStatsMatch(buildManualMatchStubForColumn(col, selectedTeam))
            }
            onResolveConflict={handleResolveConflictChoice}
            onResolveAllConflicts={handleResolveAllConflictsChoice}
          />

          {/* TERCER GRÁFICO COMPLEMENTARIO: Evolución de Minutos por Jornada */}
          <PlayerMinutesEvolutionChart
            columns={filteredMatrix.columns}
            rows={filteredMatrix.rows}
            matchDurationMinutes={filteredMatrix.matchDurationMinutes}
            selectedPlayerIds={evolutionSelectedIds}
            onChangeSelectedPlayerIds={setEvolutionSelectedIds}
          />

          {/* Grid de 2 columnas para el resto de métricas y rankings */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            
            {/* Chart 1: Performance Timeline Goals */}
            <div className="bg-slate-900/30 border border-slate-900 p-5 rounded-3xl space-y-4">
              <h5 className="font-extrabold text-xs text-slate-400 uppercase tracking-widest flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-blue-500" />
                <span>Goles a Favor vs Contra (Evolución)</span>
              </h5>

              <div className="h-72 w-full text-xs">
                {matchData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={matchData} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis dataKey="name" stroke="#64748b" />
                      <YAxis stroke="#64748b" allowDecimals={false} />
                      <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#1e293b' }} />
                      <Legend />
                      <Line type="monotone" dataKey="GolesFavor" stroke="#10b981" activeDot={{ r: 8 }} name="Goles Favor" strokeWidth={3} />
                      <Line type="monotone" dataKey="GolesContra" stroke="#ef4444" name="Goles Contra" strokeWidth={2} />
                    </LineChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center justify-center text-slate-600 font-semibold uppercase">
                    Registra estadísticas de partidos para ver la evolución
                  </div>
                )}
              </div>
            </div>

          {/* Ranking Goleadoras */}
          <div className="bg-slate-900/30 border border-slate-900 p-5 rounded-3xl space-y-4">
            <h5 className="font-extrabold text-xs text-slate-400 uppercase tracking-widest flex items-center gap-2">
              <Award className="w-4 h-4 text-amber-500" />
              <span>Ranking de Goleadoras</span>
            </h5>

            <div className="space-y-2 max-h-[280px] overflow-y-auto pr-1">
              {goalscorers.length > 0 ? (
                goalscorers.map((p, index) => (
                  <div key={p.id} className="flex items-center justify-between bg-slate-950/40 border border-slate-850 p-3 rounded-2xl">
                    <div className="flex items-center gap-3">
                      <span className={`w-6 h-6 flex items-center justify-center rounded-full font-black text-[10px] ${
                        index === 0 ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30' :
                        index === 1 ? 'bg-slate-300/20 text-slate-300 border border-slate-400/30' :
                        index === 2 ? 'bg-amber-700/20 text-amber-600 border border-amber-800/30' :
                        'bg-slate-900 text-slate-500'
                      }`}>
                        {index + 1}
                      </span>
                      <div>
                        <span className="font-bold text-white text-xs block">{p.nombre} {p.apellidos}</span>
                        <span className="text-[9px] text-slate-500 font-bold uppercase">Dorsal {p.dorsal} • {p.posicion}</span>
                      </div>
                    </div>
                    <div className="text-right">
                      <span className="text-xs font-black text-emerald-400">{p.goles}</span>
                      <span className="text-[9px] text-slate-500 font-semibold uppercase block">Goles</span>
                    </div>
                  </div>
                ))
              ) : (
                <p className="text-xs text-slate-600 italic text-center py-8">No se han registrado goles aún.</p>
              )}
            </div>
          </div>

          {/* Ranking Asistencias */}
          <div className="bg-slate-900/30 border border-slate-900 p-5 rounded-3xl space-y-4">
            <h5 className="font-extrabold text-xs text-slate-400 uppercase tracking-widest flex items-center gap-2">
              <Activity className="w-4 h-4 text-cyan-400" />
              <span>Máximas Asistentes de Gol</span>
            </h5>

            <div className="space-y-2 max-h-[280px] overflow-y-auto pr-1">
              {topAssists.length > 0 ? (
                topAssists.map((p, index) => (
                  <div key={p.id} className="flex items-center justify-between bg-slate-950/40 border border-slate-850 p-3 rounded-2xl">
                    <div className="flex items-center gap-3">
                      <span className={`w-6 h-6 flex items-center justify-center rounded-full font-black text-[10px] ${
                        index === 0 ? 'bg-cyan-500/20 text-cyan-400 border border-cyan-500/30' :
                        index === 1 ? 'bg-slate-300/20 text-slate-300 border border-slate-400/30' :
                        index === 2 ? 'bg-amber-700/20 text-amber-600 border border-amber-800/30' :
                        'bg-slate-900 text-slate-500'
                      }`}>
                        {index + 1}
                      </span>
                      <div>
                        <span className="font-bold text-white text-xs block">{p.nombre} {p.apellidos}</span>
                        <span className="text-[9px] text-slate-500 font-bold uppercase">Dorsal {p.dorsal} • {p.posicion}</span>
                      </div>
                    </div>
                    <div className="text-right">
                      <span className="text-xs font-black text-cyan-400">{p.asistencias}</span>
                      <span className="text-[9px] text-slate-500 font-semibold uppercase block">Asistencias</span>
                    </div>
                  </div>
                ))
              ) : (
                <p className="text-xs text-slate-600 italic text-center py-8">No se han registrado asistencias aún.</p>
              )}
            </div>
          </div>

          {/* Tarjetas & Disciplina */}
          <div className="bg-slate-900/30 border border-slate-900 p-5 rounded-3xl space-y-4">
            <h5 className="font-extrabold text-xs text-slate-400 uppercase tracking-widest flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-red-500" />
              <span>Control Disciplinario y Tarjetas</span>
            </h5>

            <div className="space-y-2 max-h-[280px] overflow-y-auto pr-1">
              {cardsData.length > 0 ? (
                cardsData.map((p) => {
                  const hasSuspensionWarning = p.amarillas >= 4;
                  return (
                    <div 
                      key={p.id} 
                      className={`p-3 rounded-2xl border flex items-center justify-between ${
                        hasSuspensionWarning 
                          ? 'bg-red-500/10 border-red-500/40 text-white' 
                          : 'bg-slate-950/40 border-slate-850'
                      }`}
                    >
                      <div>
                        <span className="font-bold text-white text-xs block uppercase">{p.nombre} {p.apellidos}</span>
                        <span className="text-[9px] text-slate-500 font-bold uppercase">Dorsal {p.dorsal} • {p.posicion}</span>
                      </div>

                      <div className="flex items-center gap-3">
                        <div className="flex items-center gap-1.5">
                          <span className="w-2.5 h-3.5 bg-amber-400 rounded-sm inline-block shadow-sm" />
                          <span className="text-xs font-black text-white">{p.amarillas}</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className="w-2.5 h-3.5 bg-red-600 rounded-sm inline-block shadow-sm" />
                          <span className="text-xs font-black text-white">{p.rojas}</span>
                        </div>
                      </div>
                    </div>
                  );
                })
              ) : (
                <p className="text-xs text-slate-600 italic text-center py-8">No se han registrado tarjetas.</p>
              )}
            </div>
          </div>

          </div>
        </div>
      )}

      {/* TAB 2: JUEGO & ACCIONES TÁCTICAS (Recuperaciones, Pérdidas, Córners, Faltas) */}
      {activeTab === 'juego' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            
            {/* Chart: Recuperaciones vs Pérdidas Evolución */}
            <div className="bg-slate-900/30 border border-slate-900 p-5 rounded-3xl space-y-4">
              <h5 className="font-extrabold text-xs text-slate-400 uppercase tracking-widest flex items-center gap-2">
                <Zap className="w-4 h-4 text-cyan-400" />
                <span>Balance de Posesión: Recuperaciones vs Pérdidas</span>
              </h5>

              <div className="h-72 w-full text-xs">
                {matchStatsTimeline.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={matchStatsTimeline} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis dataKey="name" stroke="#64748b" />
                      <YAxis stroke="#64748b" allowDecimals={false} />
                      <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#1e293b' }} />
                      <Legend />
                      <Bar dataKey="Recuperaciones" fill="#06b6d4" radius={[6, 6, 0, 0]} name="Recuperaciones" />
                      <Bar dataKey="Perdidas" fill="#f59e0b" radius={[6, 6, 0, 0]} name="Pérdidas" />
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center justify-center text-slate-600 font-semibold uppercase text-center p-4">
                    Registra estadísticas de recuperaciones y pérdidas en la sección de Partidos
                  </div>
                )}
              </div>
            </div>

            {/* Chart: Córners y Faltas */}
            <div className="bg-slate-900/30 border border-slate-900 p-5 rounded-3xl space-y-4">
              <h5 className="font-extrabold text-xs text-slate-400 uppercase tracking-widest flex items-center gap-2">
                <Flag className="w-4 h-4 text-blue-400" />
                <span>Evolución Córners y Faltas</span>
              </h5>

              <div className="h-72 w-full text-xs">
                {matchStatsTimeline.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={matchStatsTimeline} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis dataKey="name" stroke="#64748b" />
                      <YAxis stroke="#64748b" allowDecimals={false} />
                      <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#1e293b' }} />
                      <Legend />
                      <Line type="monotone" dataKey="CornersFavor" stroke="#3b82f6" strokeWidth={2.5} name="Córners Favor" />
                      <Line type="monotone" dataKey="CornersContra" stroke="#ef4444" strokeWidth={2} name="Córners Contra" />
                      <Line type="monotone" dataKey="FaltasFavor" stroke="#a855f7" strokeWidth={2} name="Faltas Favor" />
                      <Line type="monotone" dataKey="FaltasContra" stroke="#eab308" strokeWidth={2} name="Faltas Contra" />
                    </LineChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center justify-center text-slate-600 font-semibold uppercase text-center p-4">
                    Registra córners y faltas en cada partido
                  </div>
                )}
              </div>
            </div>

            {/* Ranking Top Recuperadoras */}
            <div className="bg-slate-900/30 border border-slate-900 p-5 rounded-3xl space-y-4">
              <h5 className="font-extrabold text-xs text-slate-400 uppercase tracking-widest flex items-center gap-2">
                <Zap className="w-4 h-4 text-cyan-400" />
                <span>Top Recuperadoras de Balón</span>
              </h5>

              <div className="space-y-2 max-h-[300px] overflow-y-auto pr-1">
                {topRecuperadoras.length > 0 ? (
                  topRecuperadoras.slice(0, 8).map((p, idx) => (
                    <div key={p.id} className="flex items-center justify-between bg-slate-950/40 border border-slate-850 p-3 rounded-2xl">
                      <div className="flex items-center gap-3">
                        <span className="w-6 h-6 flex items-center justify-center rounded-full font-black text-[10px] bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
                          {idx + 1}
                        </span>
                        <div>
                          <span className="font-bold text-white text-xs block">{p.nombre} {p.apellidos}</span>
                          <span className="text-[9px] text-slate-500 font-bold uppercase">Dorsal {p.dorsal} • {p.posicion}</span>
                        </div>
                      </div>
                      <div className="text-right">
                        <span className="text-xs font-black text-cyan-400">{p.recuperaciones}</span>
                        <span className="text-[9px] text-slate-500 font-semibold uppercase block">Balones Robados</span>
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-slate-600 italic text-center py-8">No hay recuperaciones registradas aún.</p>
                )}
              </div>
            </div>

            {/* Ranking Pérdidas de Balón */}
            <div className="bg-slate-900/30 border border-slate-900 p-5 rounded-3xl space-y-4">
              <h5 className="font-extrabold text-xs text-slate-400 uppercase tracking-widest flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400" />
                <span>Control de Pérdidas de Balón</span>
              </h5>

              <div className="space-y-2 max-h-[300px] overflow-y-auto pr-1">
                {topPerdidas.length > 0 ? (
                  topPerdidas.slice(0, 8).map((p, idx) => (
                    <div key={p.id} className="flex items-center justify-between bg-slate-950/40 border border-slate-850 p-3 rounded-2xl">
                      <div className="flex items-center gap-3">
                        <span className="w-6 h-6 flex items-center justify-center rounded-full font-black text-[10px] bg-amber-500/20 text-amber-300 border border-amber-500/30">
                          {idx + 1}
                        </span>
                        <div>
                          <span className="font-bold text-white text-xs block">{p.nombre} {p.apellidos}</span>
                          <span className="text-[9px] text-slate-500 font-bold uppercase">Dorsal {p.dorsal} • {p.posicion}</span>
                        </div>
                      </div>
                      <div className="text-right">
                        <span className="text-xs font-black text-amber-400">{p.perdidas}</span>
                        <span className="text-[9px] text-slate-500 font-semibold uppercase block">Pérdidas</span>
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-slate-600 italic text-center py-8">No hay pérdidas de balón registradas aún.</p>
                )}
              </div>
            </div>

          </div>
        </div>
      )}

      {/* TAB 3: TABLA MAESTRA DE JUGADORAS (All 10 statistics in single sortable matrix) */}
      {activeTab === 'tabla' && (
        <div className="bg-slate-900/40 border border-slate-800 p-5 rounded-3xl space-y-4 shadow-xl">
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3">
            <div>
              <h5 className="font-extrabold text-sm text-white uppercase tracking-wider flex items-center gap-2">
                <TableIcon className="w-4 h-4 text-indigo-400" />
                <span>Matriz Detallada de Estadísticas de Jugadoras</span>
              </h5>
              <p className="text-xs text-slate-400">
                Haz clic en cualquier columna para ordenar ascendentemente o descendentemente
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
              {/* Search input */}
              <div className="relative flex-1 sm:w-56">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Buscar jugadora..."
                  value={tableSearch}
                  onChange={(e) => setTableSearch(e.target.value)}
                  className="bg-slate-950 text-white text-xs rounded-xl pl-8 pr-3 py-2 border border-slate-800 w-full focus:outline-none focus:border-indigo-500"
                />
              </div>

              {/* Position Filter */}
              <select
                value={tablePositionFilter}
                onChange={(e) => setTablePositionFilter(e.target.value)}
                className="bg-slate-950 text-white text-xs rounded-xl px-3 py-2 border border-slate-800 focus:outline-none focus:border-indigo-500 cursor-pointer"
              >
                <option value="TODAS">Todas las Posiciones</option>
                <option value="PORTERO">Porteras</option>
                <option value="DEFENSA">Defensas</option>
                <option value="MEDIO">Centrocampistas</option>
                <option value="DELANTERO">Delanteras</option>
              </select>

              {/* Export CSV Button */}
              <Button
                onClick={handleExportCSV}
                className="bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold px-3 py-2 rounded-xl flex items-center gap-1.5 cursor-pointer shadow-md"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Exportar CSV</span>
              </Button>
            </div>
          </div>

          {/* Table Container */}
          <div className="overflow-x-auto rounded-2xl border border-slate-800">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-950/90 text-[10px] font-black uppercase text-slate-400 border-b border-slate-800">
                  <th onClick={() => handleSort('dorsal')} className="p-3 cursor-pointer hover:text-white">
                    <div className="flex items-center gap-1">
                      <span>Dorsal</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </div>
                  </th>
                  <th onClick={() => handleSort('nombre')} className="p-3 cursor-pointer hover:text-white">
                    <div className="flex items-center gap-1">
                      <span>Jugadora</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </div>
                  </th>
                  <th onClick={() => handleSort('posicion')} className="p-3 cursor-pointer hover:text-white">
                    <div className="flex items-center gap-1">
                      <span>Posición</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </div>
                  </th>
                  <th onClick={() => handleSort('partidosJugados')} className="p-3 text-center cursor-pointer hover:text-white">
                    <div className="flex items-center justify-center gap-1">
                      <span>PJ</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </div>
                  </th>
                  <th onClick={() => handleSort('minutos')} className="p-3 text-center cursor-pointer hover:text-white">
                    <div className="flex items-center justify-center gap-1">
                      <span>Min</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </div>
                  </th>
                  <th onClick={() => handleSort('goles')} className="p-3 text-center cursor-pointer text-emerald-400 hover:text-emerald-300">
                    <div className="flex items-center justify-center gap-1">
                      <span>Gol F</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </div>
                  </th>
                  <th onClick={() => handleSort('asistencias')} className="p-3 text-center cursor-pointer text-cyan-400 hover:text-cyan-300">
                    <div className="flex items-center justify-center gap-1">
                      <span>Asist</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </div>
                  </th>
                  <th onClick={() => handleSort('goles_encajados')} className="p-3 text-center cursor-pointer text-red-400 hover:text-red-300">
                    <div className="flex items-center justify-center gap-1">
                      <span>Gol C</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </div>
                  </th>
                  <th onClick={() => handleSort('recuperaciones')} className="p-3 text-center cursor-pointer text-cyan-400 hover:text-cyan-300">
                    <div className="flex items-center justify-center gap-1">
                      <span>Recup</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </div>
                  </th>
                  <th onClick={() => handleSort('perdidas')} className="p-3 text-center cursor-pointer text-amber-400 hover:text-amber-300">
                    <div className="flex items-center justify-center gap-1">
                      <span>Pérd</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </div>
                  </th>
                  <th onClick={() => handleSort('balanceBalon')} className="p-3 text-center cursor-pointer hover:text-white">
                    <div className="flex items-center justify-center gap-1">
                      <span>Balance</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </div>
                  </th>
                  <th onClick={() => handleSort('corners_favor')} className="p-3 text-center cursor-pointer text-blue-400 hover:text-blue-300">
                    <div className="flex items-center justify-center gap-1">
                      <span>Córner F/C</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </div>
                  </th>
                  <th onClick={() => handleSort('faltas_favor')} className="p-3 text-center cursor-pointer text-purple-400 hover:text-purple-300">
                    <div className="flex items-center justify-center gap-1">
                      <span>Faltas F/C</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </div>
                  </th>
                  <th onClick={() => handleSort('amarillas')} className="p-3 text-center cursor-pointer hover:text-white">
                    <div className="flex items-center justify-center gap-1">
                      <span>Tarj (A/R)</span>
                      <ArrowUpDown className="w-3 h-3" />
                    </div>
                  </th>
                  <th className="p-3 text-center">
                    <span>Estado RFFM</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-850">
                {filteredAndSortedPlayers.length > 0 ? (
                  filteredAndSortedPlayers.map((p) => {
                    return (
                      <tr key={p.id} className="hover:bg-slate-800/40 transition-colors">
                        <td className="p-3 font-extrabold text-slate-300">#{p.dorsal || '-'}</td>
                        <td className="p-3 font-bold text-white whitespace-nowrap">
                          {p.nombre} {p.apellidos}
                        </td>
                        <td className="p-3">
                          <span className={`text-[9px] font-extrabold px-2 py-0.5 rounded-full uppercase border ${
                            p.posicion === 'PORTERO' ? 'bg-amber-500/10 text-amber-400 border-amber-500/20' :
                            p.posicion === 'DEFENSA' ? 'bg-blue-500/10 text-blue-400 border-blue-500/20' :
                            p.posicion === 'MEDIO' ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' :
                            'bg-purple-500/10 text-purple-400 border-purple-500/20'
                          }`}>
                            {p.posicion}
                          </span>
                        </td>
                        <td className="p-3 text-center font-bold text-slate-300">{p.partidosJugados}</td>
                        <td className="p-3 text-center font-bold text-slate-300">{p.minutos}'</td>
                        <td className="p-3 text-center font-black text-emerald-400">{p.goles}</td>
                        <td className="p-3 text-center font-black text-cyan-400">{p.asistencias}</td>
                        <td className="p-3 text-center font-black text-red-400">{p.goles_encajados}</td>
                        <td className="p-3 text-center font-black text-cyan-400">{p.recuperaciones}</td>
                        <td className="p-3 text-center font-black text-amber-400">{p.perdidas}</td>
                        <td className="p-3 text-center font-black">
                          <span className={p.balanceBalon > 0 ? 'text-cyan-400' : p.balanceBalon < 0 ? 'text-amber-400' : 'text-slate-400'}>
                            {p.balanceBalon > 0 ? `+${p.balanceBalon}` : p.balanceBalon}
                          </span>
                        </td>
                        <td className="p-3 text-center font-bold text-slate-300">
                          <span className="text-blue-400">{p.corners_favor}</span>
                          <span className="text-slate-600 mx-1">/</span>
                          <span className="text-red-400">{p.corners_contra}</span>
                        </td>
                        <td className="p-3 text-center font-bold text-slate-300">
                          <span className="text-purple-400">{p.faltas_favor}</span>
                          <span className="text-slate-600 mx-1">/</span>
                          <span className="text-amber-400">{p.faltas_contra}</span>
                        </td>
                        <td className="p-3 text-center font-bold">
                          <span className="text-amber-400">{p.amarillas}</span>
                          <span className="text-slate-600 mx-1">/</span>
                          <span className="text-red-500">{p.rojas}</span>
                        </td>
                        <td className="p-3 text-center">
                          {p.estaSancionado ? (
                            <span className="text-[9px] font-black bg-red-500/20 text-red-300 border border-red-500/40 px-2 py-0.5 rounded shadow-sm animate-pulse whitespace-nowrap">
                              ⛔ Sancionado
                            </span>
                          ) : p.esApercibido ? (
                            <span className="text-[9px] font-black bg-amber-500/20 text-amber-300 border border-amber-500/40 px-2 py-0.5 rounded whitespace-nowrap">
                              ⚠️ Apercibido (4🟨)
                            </span>
                          ) : (
                            <span className="text-[9px] font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-0.5 rounded whitespace-nowrap">
                              🟢 Limpio
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={14} className="p-8 text-center text-slate-500 italic">
                      No se encontraron jugadoras que coincidan con la búsqueda.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: ASISTENCIA A ENTRENAMIENTOS */}
      {activeTab === 'asistencia' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          
          {/* Chart 2: Attendance breakdown pie chart */}
          <div className="bg-slate-900/30 border border-slate-900 p-5 rounded-3xl space-y-4">
            <h5 className="font-extrabold text-xs text-slate-400 uppercase tracking-widest flex items-center gap-2">
              <Activity className="w-4 h-4 text-emerald-500" />
              <span>Distribución de Asistencia a Entrenamientos</span>
            </h5>

            <div className="h-72 w-full flex flex-col sm:flex-row items-center justify-center text-xs">
              {overallStats.attendanceRate > 0 ? (
                <>
                  <div className="w-full sm:w-1/2 h-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={attendanceData}
                          cx="50%"
                          cy="50%"
                          innerRadius={60}
                          outerRadius={80}
                          paddingAngle={5}
                          dataKey="value"
                        >
                          {attendanceData.map((entry, index) => (
                            <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#1e293b' }} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  
                  <div className="w-full sm:w-1/2 space-y-2 px-4">
                    {attendanceData.map((entry, index) => (
                      <div key={entry.name} className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className="w-3 h-3 rounded-full" style={{ backgroundColor: COLORS[index % COLORS.length] }} />
                          <span className="text-slate-400 font-semibold">{entry.name}</span>
                        </div>
                        <span className="font-bold text-white">{entry.value}</span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="h-full flex items-center justify-center text-slate-600 font-semibold uppercase">
                  Registra asistencia diaria para graficar
                </div>
              )}
            </div>
          </div>

          {/* Tendencia de Asistencia por Sesión */}
          <div className="bg-slate-900/30 border border-slate-900 p-5 rounded-3xl space-y-4">
            <h5 className="font-extrabold text-xs text-slate-400 uppercase tracking-widest flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-purple-500" />
              <span>Tendencia de Asistencia (% por Sesión)</span>
            </h5>

            <div className="h-72 w-full text-xs">
              {sessionTrendData.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={sessionTrendData} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey="fecha" stroke="#64748b" />
                    <YAxis stroke="#64748b" domain={[0, 100]} />
                    <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#1e293b' }} />
                    <Line type="monotone" dataKey="Asistencia" stroke="#a855f7" strokeWidth={3} activeDot={{ r: 8 }} name="Asistencia %" />
                  </LineChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-full flex items-center justify-center text-slate-600 font-semibold uppercase text-center p-4">
                  Registra sesiones para ver la tendencia histórica
                </div>
              )}
            </div>
          </div>

          {/* Ranking Asistencia Jugadoras */}
          <div className="bg-slate-900/30 border border-slate-900 p-5 rounded-3xl space-y-4 lg:col-span-2">
            <h5 className="font-extrabold text-xs text-slate-400 uppercase tracking-widest flex items-center gap-2">
              <Users className="w-4 h-4 text-emerald-500" />
              <span>Asistencia a Entrenamientos por Jugadora (%)</span>
            </h5>

            <div className="h-72 w-full text-xs">
              {playerAttendanceRank.some(p => p.Asistencia > 0) ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={playerAttendanceRank.slice(0, 15)} margin={{ top: 10, right: 10, left: -25, bottom: 10 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey="name" stroke="#64748b" angle={-15} textAnchor="end" interval={0} />
                    <YAxis stroke="#64748b" domain={[0, 100]} />
                    <Tooltip contentStyle={{ backgroundColor: '#0f172a', borderColor: '#1e293b' }} />
                    <Bar dataKey="Asistencia" fill="#10b981" radius={[8, 8, 0, 0]} name="Asistencia Entrenos %" />
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-full flex items-center justify-center text-slate-600 font-semibold uppercase text-center p-4">
                  No hay registros de asistencia.
                </div>
              )}
            </div>
          </div>

        </div>
      )}

      {/* TAB 5: ACTAS ARBITRALES & DISCIPLINA RFFM */}
      {activeTab === 'actas_disciplina' && (() => {
        const teamActasDb = getTeamActasData(selectedTeam);
        const playersActaList = Object.values(teamActasDb.playersSummary || {}).sort((a, b) => {
          if (b.amarillas !== a.amarillas) return b.amarillas - a.amarillas;
          if (b.goles !== a.goles) return b.goles - a.goles;
          return (parseInt(a.dorsal) || 99) - (parseInt(b.dorsal) || 99);
        });

        const totalAmarillasActas = playersActaList.reduce((acc, p) => acc + p.amarillas, 0);
        const totalRojasActas = playersActaList.reduce((acc, p) => acc + p.rojas, 0);
        const totalGolesActas = playersActaList.reduce((acc, p) => acc + p.goles, 0);
        const actasList = teamActasDb.actas || [];

        const handleSyncNow = async () => {
          setIsSyncingActas(true);
          try {
            const res = await syncTeamWithFederationFull(selectedTeam);
            setActasVersion(v => v + 1);
            toast.success(`Datos federativos y actas de ${res.config.categoryName} (Jornada ${res.latestJornada}) sincronizados con éxito`);
          } catch (err: any) {
            toast.error(err.message || 'Error sincronizando actas de la federación');
          } finally {
            setIsSyncingActas(false);
          }
        };

        return (
          <div className="space-y-6 animate-in fade-in duration-200">
            {/* Top Control Header */}
            <div className="bg-slate-900 border border-amber-500/30 rounded-3xl p-5 shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <ShieldAlert className="w-5 h-5 text-amber-400" />
                  <h3 className="text-lg font-black text-white uppercase tracking-tight">
                    Registro Oficial de Actas Arbitrales y Disciplina Federativa
                  </h3>
                </div>
                <p className="text-xs text-slate-400 mt-1">
                  Datos extraídos directamente de los informes arbitrales de la Real Federación de Fútbol de Madrid ({teamActasDb.categoryName}).
                </p>
                <div className="text-[10px] text-slate-500 mt-1 flex items-center gap-2">
                  <span>Última sincronización: {new Date(teamActasDb.updatedAt).toLocaleString('es-ES')}</span>
                  <span>•</span>
                  <span>{actasList.length} actas oficiales registradas</span>
                </div>
              </div>

              <Button
                onClick={handleSyncNow}
                disabled={isSyncingActas}
                className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs uppercase px-4 py-2.5 rounded-xl flex items-center gap-2 shadow-lg shadow-amber-950/40 cursor-pointer"
              >
                <RefreshCw className={`w-4 h-4 ${isSyncingActas ? 'animate-spin' : ''}`} />
                <span>{isSyncingActas ? 'Sincronizando Actas...' : 'Actualizar con Web RFFM'}</span>
              </Button>
            </div>

            {/* 4 Summary KPI Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4">
                <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Tarjetas Amarillas</span>
                <div className="text-2xl font-black text-amber-400 mt-1 flex items-center gap-2">
                  <span>🟨</span>
                  <span>{totalAmarillasActas}</span>
                </div>
                <span className="text-[10px] text-slate-500 mt-1 block">Acumuladas en actas</span>
              </div>

              <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4">
                <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Tarjetas Rojas</span>
                <div className="text-2xl font-black text-rose-500 mt-1 flex items-center gap-2">
                  <span>🟥</span>
                  <span>{totalRojasActas}</span>
                </div>
                <span className="text-[10px] text-slate-500 mt-1 block">Expulsiones directas / doble A</span>
              </div>

              <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4">
                <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Goles Oficiales RFFM</span>
                <div className="text-2xl font-black text-emerald-400 mt-1 flex items-center gap-2">
                  <span>⚽</span>
                  <span>{totalGolesActas}</span>
                </div>
                <span className="text-[10px] text-slate-500 mt-1 block">En actas arbitrales</span>
              </div>

              <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-4">
                <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Partidos con Acta</span>
                <div className="text-2xl font-black text-blue-400 mt-1 flex items-center gap-2">
                  <span>📋</span>
                  <span>{actasList.length}</span>
                </div>
                <span className="text-[10px] text-slate-500 mt-1 block">Jornadas disputadas</span>
              </div>
            </div>

            {/* Official Disciplinary Board (Table) */}
            <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-5 space-y-4 shadow-xl">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-3">
                <div>
                  <h4 className="text-sm font-black text-white uppercase tracking-wider flex items-center gap-2">
                    <span>⚖️ Control Disciplinario y Ciclo de 5 Tarjetas (RFFM)</span>
                  </h4>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Seguimiento oficial de ciclo federativo: al acumular 5 amarillas se cumple sanción de 1 partido; 4 amarillas entra en estado de apercibido.
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto rounded-2xl border border-slate-800">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-950/90 text-[10px] font-black uppercase text-slate-400 border-b border-slate-800">
                      <th className="p-3 text-center w-12">Dorsal</th>
                      <th className="p-3">Jugador / Nombre en Acta</th>
                      <th className="p-3 text-center">Convocatorias</th>
                      <th className="p-3 text-center">Titularidades</th>
                      <th className="p-3 text-center">Minutos</th>
                      <th className="p-3 text-center text-emerald-400">Goles ⚽</th>
                      <th className="p-3 text-center text-amber-400">Amarillas 🟨</th>
                      <th className="p-3 text-center text-rose-500">Rojas 🟥</th>
                      <th className="p-3 text-center">Ciclo 5 Tarjetas</th>
                      <th className="p-3 text-center">Estado Disciplinario</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-850">
                    {playersActaList.map((p) => {
                      const cicloCount = p.amarillas % 5;
                      return (
                        <tr key={p.nombreCompleto} className="hover:bg-slate-800/40 transition-colors">
                          <td className="p-3 text-center font-mono font-black text-slate-300">#{p.dorsal}</td>
                          <td className="p-3 font-bold text-white whitespace-nowrap">
                            <div className="flex flex-col">
                              <span>{p.nombreCorto}</span>
                              <span className="text-[10px] text-slate-400 font-normal">{p.nombreCompleto}</span>
                            </div>
                          </td>
                          <td className="p-3 text-center font-bold text-slate-300">{p.convocatorias}</td>
                          <td className="p-3 text-center font-bold text-slate-300">{p.titularidades}</td>
                          <td className="p-3 text-center font-bold text-blue-300">{p.minutos}'</td>
                          <td className="p-3 text-center font-black text-emerald-400">
                            {p.goles > 0 ? `⚽ ${p.goles}` : '0'}
                          </td>
                          <td className="p-3 text-center font-black text-amber-400">
                            {p.amarillas > 0 ? (
                              <span className="bg-amber-500/20 text-amber-300 px-2 py-0.5 rounded-full border border-amber-500/30">
                                🟨 {p.amarillas}
                              </span>
                            ) : (
                              <span className="text-slate-500">0</span>
                            )}
                          </td>
                          <td className="p-3 text-center font-black text-rose-500">
                            {p.rojas > 0 ? (
                              <span className="bg-rose-500/20 text-rose-300 px-2 py-0.5 rounded-full border border-rose-500/30">
                                🟥 {p.rojas}
                              </span>
                            ) : (
                              <span className="text-slate-500">0</span>
                            )}
                          </td>
                          <td className="p-3 text-center">
                            <div className="flex items-center justify-center gap-1">
                              {[1, 2, 3, 4, 5].map((slot) => (
                                <span
                                  key={slot}
                                  className={`w-3.5 h-4.5 rounded-xs inline-block border ${
                                    slot <= cicloCount
                                      ? 'bg-amber-400 border-amber-500 shadow-sm'
                                      : 'bg-slate-800 border-slate-700'
                                  }`}
                                  title={`Tarjeta ${slot} de 5`}
                                />
                              ))}
                              <span className="text-[9px] font-mono text-slate-400 ml-1">({cicloCount}/5)</span>
                            </div>
                          </td>
                          <td className="p-3 text-center">
                            {p.estaSancionado ? (
                              <span className="text-[9px] font-black bg-red-500/20 text-red-300 border border-red-500/40 px-2 py-1 rounded-full shadow-sm animate-pulse inline-flex items-center gap-1">
                                <span>⛔</span>
                                <span>Sancionado ({p.partidosSancion} part.)</span>
                              </span>
                            ) : p.esApercibido ? (
                              <span className="text-[9px] font-black bg-amber-500/20 text-amber-300 border border-amber-500/40 px-2 py-1 rounded-full inline-flex items-center gap-1">
                                <span>⚠️</span>
                                <span>Apercibido (4 🟨)</span>
                              </span>
                            ) : (
                              <span className="text-[9px] font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-1 rounded-full inline-flex items-center gap-1">
                                <span>🟢</span>
                                <span>Limpio / Disponible</span>
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Official Match Reports Log */}
            <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-5 space-y-4 shadow-xl">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div>
                  <h4 className="text-sm font-black text-white uppercase tracking-wider flex items-center gap-2">
                    <FileText className="w-4 h-4 text-blue-400" />
                    <span>Actas Arbitrales Oficiales RFFM (Jornadas Disputadas)</span>
                  </h4>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Detalle oficial de goles y tarjetas registrados en cada jornada de la competición.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {actasList.map((acta) => (
                  <div key={acta.codacta} className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between text-xs border-b border-slate-850 pb-2">
                      <span className="font-black text-blue-400 uppercase tracking-wider">Jornada {acta.jornada}</span>
                      <span className="text-slate-400">{acta.fecha} • {acta.hora} h</span>
                    </div>

                    <div className="flex items-center justify-between py-1">
                      <div className="flex-1 text-right pr-3">
                        <span className="font-bold text-xs text-white block">{acta.local}</span>
                      </div>
                      <div className="bg-slate-900 border border-slate-800 px-3 py-1 rounded-xl text-center">
                        <span className="text-base font-black text-white">{acta.golesLocal} - {acta.golesVisitante}</span>
                      </div>
                      <div className="flex-1 text-left pl-3">
                        <span className="font-bold text-xs text-white block">{acta.visitante}</span>
                      </div>
                    </div>

                    <div className="text-[10px] text-slate-400 space-y-1 bg-slate-900/60 p-2.5 rounded-xl border border-slate-850">
                      <div><strong className="text-slate-300 font-semibold">Campo:</strong> {acta.campo}</div>
                      <div><strong className="text-slate-300 font-semibold">Árbitro:</strong> {acta.arbitro}</div>
                    </div>

                    {/* Goals */}
                    {acta.goles.length > 0 && (
                      <div className="text-[10px] space-y-1">
                        <strong className="text-emerald-400 font-bold block uppercase text-[9px]">⚽ Goles del Acta:</strong>
                        <div className="space-y-0.5">
                          {acta.goles.map((g, idx) => (
                            <div key={idx} className="flex items-center justify-between text-slate-300 bg-slate-900/40 px-2 py-0.5 rounded">
                              <span>{g.nombreJugador} {g.dorsal ? `(#${g.dorsal})` : ''} ({g.equipo})</span>
                              <span className="font-mono text-emerald-400">{g.minuto}'</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Cards */}
                    {acta.tarjetas.length > 0 && (
                      <div className="text-[10px] space-y-1">
                        <strong className="text-amber-400 font-bold block uppercase text-[9px]">🟨 Tarjetas del Acta:</strong>
                        <div className="space-y-0.5">
                          {acta.tarjetas.map((t, idx) => (
                            <div key={idx} className="flex items-center justify-between text-slate-300 bg-slate-900/40 px-2 py-0.5 rounded">
                              <span className="flex items-center gap-1">
                                <span>{t.tipo === 'amarilla' ? '🟨' : '🟥'}</span>
                                <span>{t.nombreJugador} {t.dorsal ? `(#${t.dorsal})` : ''} ({t.equipo})</span>
                              </span>
                              <span className="font-mono text-amber-400">{t.minuto}'</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="pt-1">
                      <a
                        href={acta.actaUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[10px] font-black text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 flex items-center justify-center gap-1.5 py-1.5 rounded-xl transition-all"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Abrir Acta Oficial Federativa (RFFM.es) ↗</span>
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Reutilización exacta del modal manual de INFANTIL B para categorías sin minutos automáticos RFFM */}
      {editingStatsMatch && (
        <MatchStatsModal
          isOpen={!!editingStatsMatch}
          match={editingStatsMatch}
          teamName={selectedTeam}
          allPlayers={rawPlayersList}
          onClose={() => setEditingStatsMatch(null)}
          onSaveMatch={handleSaveManualStatsFromEstadisticas}
        />
      )}

    </div>
  );
}
