import React, { useState, useEffect, useMemo, useRef } from 'react';
import { 
  X, 
  Save, 
  Zap, 
  ShieldAlert, 
  Target, 
  Flag, 
  Shield, 
  Award, 
  AlertTriangle, 
  Clock, 
  Plus, 
  Minus, 
  Check, 
  UserCheck, 
  ChevronRight, 
  Trophy,
  BarChart2,
  ListOrdered,
  Sparkles,
  RefreshCw,
  Eye,
  Search,
  Users,
  Filter,
  Compass,
  ChevronDown,
  Layers,
  MapPin,
  Play,
  Pause,
  Square,
  RotateCcw,
  FastForward,
  Timer,
  ArrowRightLeft,
  CheckCircle2,
  Trash2,
  Star,
  LayoutGrid,
  List,
  ChevronUp
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  ensureScoutingPlayersHydrated,
  getScoutingLocalPlayers,
  SCOUTING_PLAYERS_UPDATED_EVENT,
} from '@/lib/scoutingPlayersStore';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { toast } from 'sonner';
import { isPlayerMatch, normalizePlayerNameKey, cleanPhotoUrl } from '@/lib/utils';
import { JUGADORAS_ADJUNTAS } from '@/data/jugadorasData';
import { getCategoryMatchDuration } from '@/lib/matchDuration';
import MatchTacticalPitch, { MatchSubstitution } from './MatchTacticalPitch';
import UDLaPovedaLogo from '@/components/layout/UDLaPovedaLogo';
import RivalBadge from '@/components/partidos/RivalBadge';

export const POSICIONES_CAMPO = [
  'Portero',
  'Central Diestro',
  'Central Zurdo',
  'Lateral Derecho',
  'Lateral Izquierdo',
  'Medio Centro',
  'Interior Derecha',
  'Interior Izquierda',
  'Extremo Derecha',
  'Extremo Izquierda',
  'Delantero'
] as const;

export type PosicionCampo = typeof POSICIONES_CAMPO[number];

export function getPlayerRoleCategory(posRaw?: string): 'portero' | 'defensa' | 'medio' | 'delantero' {
  const p = (posRaw || '').toLowerCase().trim();
  if (!p) return 'medio';

  // 1. Portero
  if (p.includes('port') || p === 'por' || p === 'gk') return 'portero';

  // 2. Delantero / Extremos / Puntas
  if (
    p.includes('delan') || 
    p.includes('punta') || 
    p.includes('ariete') || 
    p.includes('extremo') || 
    p.startsWith('ext') ||
    p === 'dc' || p === 'ei' || p === 'ed' || p === 'del' || p === 'att' || p === 'fw'
  ) {
    return 'delantero';
  }

  // 3. Centrocampistas / Pivotes / Medios / Interiores / Mediapuntas (Must be checked before Defensas)
  if (
    p.includes('pivote') || 
    p.includes('medio') || 
    p.includes('centrocamp') || 
    p.includes('interior') || 
    p.includes('media punta') || 
    p.includes('mediapunta') || 
    p.includes('enganche') || 
    p.includes('volante') ||
    p === 'mc' || p === 'mcd' || p === 'mco' || p === 'ii' || p === 'id' || p === 'mi' || p === 'md' || p === 'piv'
  ) {
    return 'medio';
  }

  // 4. Defensas / Centrales / Laterales / Carrileros / Cierres
  if (
    p.includes('def') || 
    p.includes('central') || 
    p.includes('lateral') || 
    p.includes('carril') || 
    p.includes('cierre') || 
    p.includes('libero') || 
    p.includes('líbero') ||
    p === 'cz' || p === 'cd' || p === 'ci' || p === 'li' || p === 'ld' || p === 'dfc' || p === 'cb' || p === 'lb' || p === 'rb'
  ) {
    return 'defensa';
  }

  return 'medio';
}

export function getDefaultCampoPosition(posRaw?: string, lateralidad?: string): PosicionCampo {
  if (!posRaw) return 'Medio Centro';
  const p = posRaw.toLowerCase().trim();
  const lat = (lateralidad || '').toLowerCase().trim();
  
  // 1. Portero
  if (p.includes('port') || p === 'por' || p === 'gk') return 'Portero';

  // 2. Delantero / Extremos / Puntas
  if ((p.includes('ext') || p.includes('extremo')) && (p.includes('izq') || p.includes('zur') || p === 'ei' || lat.includes('izq') || lat.includes('zur'))) return 'Extremo Izquierda';
  if ((p.includes('ext') || p.includes('extremo')) && (p.includes('der') || p.includes('die') || p === 'ed' || lat.includes('der') || lat.includes('die'))) return 'Extremo Derecha';
  if (p === 'ei') return 'Extremo Izquierda';
  if (p === 'ed') return 'Extremo Derecha';
  if (p.includes('extremo')) return lat.includes('izq') ? 'Extremo Izquierda' : 'Extremo Derecha';
  if (p.includes('delant') || p.includes('punta') || p.includes('ariete') || p === 'dc' || p === 'del') return 'Delantero';

  // 3. Centrocampistas, Interiores, Pivotes
  if (p.includes('pivote') || p.includes('mcd') || p === 'piv') return 'Medio Centro';
  if (p.includes('int') && (p.includes('izq') || p.includes('zur') || p === 'ii' || lat.includes('izq'))) return 'Interior Izquierda';
  if (p.includes('int') && (p.includes('der') || p.includes('die') || p === 'id' || lat.includes('der'))) return 'Interior Derecha';
  if (p === 'ii' || p === 'mi') return 'Interior Izquierda';
  if (p === 'id' || p === 'md') return 'Interior Derecha';
  if (p.includes('interior')) return lat.includes('der') ? 'Interior Derecha' : 'Interior Izquierda';
  if (p.includes('media punta') || p.includes('mediapunta') || p === 'mco') return lat.includes('der') ? 'Interior Derecha' : 'Interior Izquierda';
  if (p.includes('medio') || p.includes('volante') || p.includes('centrocamp') || p === 'mc') return 'Medio Centro';

  // 4. Laterales
  if ((p.includes('lat') || p.includes('carril')) && (p.includes('izq') || p.includes('zur') || p === 'li' || lat.includes('izq') || lat.includes('zur'))) return 'Lateral Izquierdo';
  if ((p.includes('lat') || p.includes('carril')) && (p.includes('der') || p.includes('die') || p === 'ld' || lat.includes('der') || lat.includes('die'))) return 'Lateral Derecho';
  if (p === 'li') return 'Lateral Izquierdo';
  if (p === 'ld') return 'Lateral Derecho';
  if (p.includes('lateral') || p.includes('carrilero') || p.includes('carril')) return lat.includes('izq') ? 'Lateral Izquierdo' : 'Lateral Derecho';

  // 5. Centrales y Defensas
  if (p.includes('central') && (p.includes('izq') || p.includes('zur') || p === 'cz' || p === 'ci' || lat.includes('izq') || lat.includes('zur'))) return 'Central Zurdo';
  if (p.includes('central') && (p.includes('der') || p.includes('die') || p === 'cd' || lat.includes('der') || lat.includes('die'))) return 'Central Diestro';
  if (p === 'cz' || p === 'ci') return 'Central Zurdo';
  if (p === 'cd') return 'Central Diestro';
  if (p.includes('central') || p.includes('cierre') || p.includes('defensa') || p === 'def' || p === 'dfc') return lat.includes('izq') ? 'Central Zurdo' : 'Central Diestro';

  return 'Medio Centro';
}

/**
 * Abreviatura táctica ultracompacta para visualización directa en pantalla
 */
export function getPositionAbbr(pos?: string): string {
  if (!pos) return 'CAM';
  const p = pos.toLowerCase().trim();
  if (p.includes('port') || p === 'por' || p === 'gk') return 'POR';
  if ((p.includes('lat') || p.includes('carril')) && (p.includes('der') || p.includes('die') || p === 'ld')) return 'LD';
  if ((p.includes('lat') || p.includes('carril')) && (p.includes('izq') || p.includes('zur') || p === 'li')) return 'LI';
  if (p.includes('lateral')) return 'LAT';
  if (p.includes('central') && (p.includes('der') || p.includes('die') || p === 'cd')) return 'CD';
  if (p.includes('central') && (p.includes('izq') || p.includes('zur') || p === 'cz' || p === 'ci')) return 'CZ';
  if (p.includes('central') || p.includes('defensa') || p === 'def' || p === 'dfc') return 'CEN';
  if (p.includes('pivote') || p === 'piv' || p === 'mcd') return 'PIV';
  if (p.includes('interior') && (p.includes('der') || p.includes('die') || p === 'id')) return 'ID';
  if (p.includes('interior') && (p.includes('izq') || p.includes('zur') || p === 'ii')) return 'II';
  if (p.includes('media punta') || p.includes('mediapunta') || p === 'mco') return 'MCO';
  if (p.includes('medio') || p.includes('centrocamp') || p === 'mc') return 'MC';
  if (p.includes('extremo') && (p.includes('der') || p.includes('die') || p === 'ed')) return 'ED';
  if (p.includes('extremo') && (p.includes('izq') || p.includes('zur') || p === 'ei')) return 'EI';
  if (p.includes('extremo')) return 'EXT';
  if (p.includes('delant') || p.includes('punta') || p.includes('ariete') || p === 'dc' || p === 'del') return 'DC';
  return pos.slice(0, 4).toUpperCase();
}

/**
 * Orden táctico estándar de fútbol (Portero -> Defensas -> Centrocampistas -> Delanteros)
 */
export function getTacticalSortOrder(pos?: string): number {
  if (!pos) return 50;
  const p = pos.toLowerCase().trim();
  if (p.includes('port') || p === 'por' || p === 'gk') return 1;
  if ((p.includes('lat') || p.includes('carril')) && (p.includes('der') || p.includes('die') || p === 'ld')) return 2;
  if (p.includes('central') && (p.includes('der') || p.includes('die') || p === 'cd')) return 3;
  if (p.includes('central') && (p.includes('izq') || p.includes('zur') || p === 'cz' || p === 'ci')) return 4;
  if (p.includes('central')) return 5;
  if ((p.includes('lat') || p.includes('carril')) && (p.includes('izq') || p.includes('zur') || p === 'li')) return 6;
  if (p.includes('lateral')) return 7;
  if (p.includes('pivote') || p === 'piv' || p === 'mcd') return 8;
  if (p.includes('medio') || p.includes('centrocamp') || p === 'mc') return 9;
  if (p.includes('interior') && (p.includes('der') || p.includes('die') || p === 'id')) return 10;
  if (p.includes('interior') && (p.includes('izq') || p.includes('zur') || p === 'ii')) return 11;
  if (p.includes('media punta') || p.includes('mediapunta') || p === 'mco') return 12;
  if (p.includes('extremo') && (p.includes('der') || p.includes('die') || p === 'ed')) return 13;
  if (p.includes('extremo') && (p.includes('izq') || p.includes('zur') || p === 'ei')) return 14;
  if (p.includes('delant') || p.includes('punta') || p.includes('ariete') || p === 'dc') return 15;
  return 20;
}

export type ChronoPhase = 'pre' | '1t' | 'descanso' | '2t' | 'finalizado';

/**
 * Calcula el minuto de juego oficial formateado según el tiempo transcurrido y la fase:
 * - 1er tiempo: de 0 a 45 más descuento. Si son 47 min de partido total (minuto 2 de descuento), devuelve "45+2'".
 * - 2º tiempo: empieza en minuto 45. De 45 a 90 más descuento. Si son 93 min de partido (minuto 3 de descuento), devuelve "90+3'".
 */
export function formatMatchMinute(seconds: number, phase: ChronoPhase, totalMinutes: number = 90, halfMinutes: number = 45): string {
  if (phase === 'pre') return "0'";

  if (phase === '1t' || phase === 'descanso') {
    const elapsedMinutes = Math.floor(seconds / 60);
    if (elapsedMinutes < halfMinutes) {
      return `${elapsedMinutes}'`;
    } else {
      // 1er tiempo en descuento (ej: min 37 en infantil -> "35+2'")
      const extraMinutes = Math.floor((seconds - halfMinutes * 60) / 60);
      return `${halfMinutes}+${extraMinutes}'`;
    }
  }

  // 2ª Parte o Finalizado (arranca en halfMinutes')
  const elapsedMinutes = Math.floor(seconds / 60);
  if (elapsedMinutes < totalMinutes) {
    return `${elapsedMinutes}'`;
  } else {
    // 2º tiempo en descuento (ej: min 73 en infantil -> "70+3'")
    const extraMinutes = Math.floor((seconds - totalMinutes * 60) / 60);
    return `${totalMinutes}+${extraMinutes}'`;
  }
}

/**
 * Devuelve los valores de visualización del marcador digital del cronómetro adaptado a la duración de la categoría
 */
export function getChronoDisplay(seconds: number, phase: ChronoPhase, isRunning: boolean = false, totalMinutes: number = 90, halfMinutes: number = 45) {
  if (phase === 'pre') {
    return {
      mainTime: '00:00',
      extraTime: null,
      matchMinuteStr: "0'",
      phaseLabel: 'Sin Iniciar (Pre-Partido)',
      isExtraTime: false
    };
  }

  if (phase === '1t' || phase === 'descanso') {
    const isFirstHalfDiscount = seconds > halfMinutes * 60;
    if (!isFirstHalfDiscount) {
      const mins = Math.floor(seconds / 60);
      const secs = seconds % 60;
      return {
        mainTime: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
        extraTime: null,
        matchMinuteStr: `${mins}'`,
        phaseLabel: phase === 'descanso' 
          ? 'Descanso (Fin 1ª Parte)' 
          : isRunning 
          ? '1ª Parte en juego' 
          : '1ª Parte (En pausa)',
        isExtraTime: false
      };
    } else {
      const extraTotalSecs = seconds - halfMinutes * 60;
      const extraMins = Math.floor(extraTotalSecs / 60);
      const extraSecs = extraTotalSecs % 60;
      return {
        mainTime: `${String(halfMinutes).padStart(2, '0')}:00`,
        extraTime: `+${String(extraMins).padStart(2, '0')}:${String(extraSecs).padStart(2, '0')}`,
        matchMinuteStr: `${halfMinutes}+${extraMins}'`,
        phaseLabel: phase === 'descanso' 
          ? 'Descanso (Fin 1ª Parte)' 
          : isRunning 
          ? '1ª Parte (+Descuento)' 
          : '1ª Parte (+Desc. Pausado)',
        isExtraTime: true
      };
    }
  }

  // 2ª Parte ('2t' o 'finalizado')
  const isSecondHalfDiscount = seconds > totalMinutes * 60;
  if (!isSecondHalfDiscount) {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return {
      mainTime: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
      extraTime: null,
      matchMinuteStr: `${mins}'`,
      phaseLabel: phase === 'finalizado' 
        ? 'Partido Finalizado' 
        : isRunning 
        ? '2ª Parte en juego' 
        : seconds === halfMinutes * 60
        ? `2ª Parte (Listo en ${halfMinutes}:00)`
        : '2ª Parte (En pausa)',
      isExtraTime: false
    };
  } else {
    const extraTotalSecs = seconds - totalMinutes * 60;
    const extraMins = Math.floor(extraTotalSecs / 60);
    const extraSecs = extraTotalSecs % 60;
    return {
      mainTime: `${String(totalMinutes).padStart(2, '0')}:00`,
      extraTime: `+${String(extraMins).padStart(2, '0')}:${String(extraSecs).padStart(2, '0')}`,
      matchMinuteStr: `${totalMinutes}+${extraMins}'`,
      phaseLabel: phase === 'finalizado' 
        ? 'Partido Finalizado' 
        : isRunning 
        ? '2ª Parte (+Descuento)' 
        : '2ª Parte (+Desc. Pausado)',
      isExtraTime: true
    };
  }
}

export interface PlayerPositionStatRecord {
  minutos?: number;
  goles_metidos?: number;
  goles_encajados?: number;
  asistencias?: number;
  perdidas_balon?: number;
  recuperaciones_balon?: number;
  tarjetas_amarillas?: number;
  tarjetas_rojas?: number;
  faltas_favor?: number;
  faltas_contra?: number;
}

export interface MatchPlayerStat {
  playerId: string;
  nombre: string;
  apellidos: string;
  apodo?: string;
  foto_url?: string;
  dorsal: string;
  posicion: string;
  posicionActiva?: string;
  stats_por_posicion?: Record<string, PlayerPositionStatRecord>;
  titular?: boolean;
  suplente?: boolean;
  minutos?: number;
  tarjetas_amarillas?: number;
  tarjetas_rojas?: number;
  goles_metidos?: number;
  goles_encajados?: number;
  asistencias?: number;
  perdidas_balon?: number;
  recuperaciones_balon?: number;
  corners_favor?: number;
  corners_contra?: number;
  faltas_favor?: number;
  faltas_contra?: number;
  isConvocada?: boolean;
}

export interface MatchTotals {
  goles_favor: number;
  goles_contra: number;
  asistencias: number;
  recuperaciones_balon: number;
  perdidas_balon: number;
  corners_favor: number;
  corners_contra: number;
  faltas_favor: number;
  faltas_contra: number;
  tarjetas_amarillas: number;
  tarjetas_rojas: number;
}

interface MatchStatsModalProps {
  isOpen: boolean;
  match: any;
  teamName: string;
  allPlayers: any[];
  onClose: () => void;
  onSaveMatch: (updatedMatch: any) => Promise<void> | void;
}

type StatCategory = 
  | 'goles_metidos' 
  | 'goles_encajados' 
  | 'asistencias'
  | 'recuperaciones_balon' 
  | 'perdidas_balon' 
  | 'tarjetas_amarillas' 
  | 'tarjetas_rojas' 
  | 'corners_favor' 
  | 'corners_contra' 
  | 'faltas_favor' 
  | 'faltas_contra'
  | 'minutos';

export default function MatchStatsModal({
  isOpen,
  match,
  teamName,
  allPlayers,
  onClose,
  onSaveMatch
}: MatchStatsModalProps) {
  if (!isOpen || !match) return null;

  // Active sub-tab
  const [activeTab, setActiveTab] = useState<'rapido' | 'matriz' | 'campo' | 'resumen'>('rapido');

  // Substitutions history and active state
  const [substitutions, setSubstitutions] = useState<MatchSubstitution[]>([]);

  // Selected player in Quick Tracker
  const [selectedPlayerId, setSelectedPlayerId] = useState<string>('');

  // Search filter
  const [playerSearch, setPlayerSearch] = useState<string>('');

  // Filter mode: 'campo' | 'titulares' | 'banquillo' | 'convocadas' | 'con_eventos' | 'todas'
  const [rosterFilter, setRosterFilter] = useState<'campo' | 'titulares' | 'banquillo' | 'convocadas' | 'con_eventos' | 'todas'>('campo');

  // View mode in left roster panel: 'compact_1col' (ajuste vertical 11 titulares sin scroll) | 'grid_2col' (cuadrícula 2 columnas)
  const [rosterViewMode, setRosterViewMode] = useState<'compact_1col' | 'grid_2col'>('compact_1col');

  // Toggle for expanded collective counters (default false to save vertical space and ensure 11 starters fit without scroll)
  const [showExpandedCollective, setShowExpandedCollective] = useState(false);

  // Player Stats array
  const [playerStats, setPlayerStats] = useState<MatchPlayerStat[]>([]);

  // Team-level totals
  const [teamTotals, setTeamTotals] = useState<MatchTotals>({
    goles_favor: match.goles_favor ?? 0,
    goles_contra: match.goles_contra ?? 0,
    asistencias: 0,
    recuperaciones_balon: 0,
    perdidas_balon: 0,
    corners_favor: 0,
    corners_contra: 0,
    faltas_favor: 0,
    faltas_contra: 0,
    tarjetas_amarillas: 0,
    tarjetas_rojas: 0
  });

  // Recent events log for visual feedback on iPad touch
  const [eventLogs, setEventLogs] = useState<{ id: string; time: string; text: string; type: string }[]>([]);

  // Track initialized match ID so background parent re-renders never wipe in-progress edits
  const initializedMatchIdRef = useRef<string | null>(null);

  // Cronómetro de partido
  const [chronoSeconds, setChronoSeconds] = useState<number>(() => {
    return match.estadisticas?.cronometro?.seconds ?? 0;
  });
  const [chronoPhase, setChronoPhase] = useState<ChronoPhase>(() => {
    return (match.estadisticas?.cronometro?.phase as ChronoPhase) ?? 'pre';
  });
  const [isChronoRunning, setIsChronoRunning] = useState<boolean>(() => {
    return match.estadisticas?.cronometro?.isRunning ?? false;
  });

  // Ticker de 1 segundo
  useEffect(() => {
    let interval: NodeJS.Timeout | null = null;
    if (isChronoRunning) {
      interval = setInterval(() => {
        setChronoSeconds(prev => prev + 1);
      }, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isChronoRunning]);

  const durationConfig = useMemo(() => {
    return getCategoryMatchDuration(teamName || match.team_id || match.team_name);
  }, [teamName, match.team_id, match.team_name]);

  const { totalMinutes: catTotalMins, halfMinutes: catHalfMins } = durationConfig;

  // Función unificada para registrar eventos con el minuto del partido (ej: "35+2'", "40+1'", "45+2'")
  const addEventLog = (text: string, type: string, forcedTime?: string) => {
    const timeToUse = forcedTime || formatMatchMinute(chronoSeconds, chronoPhase, catTotalMins, catHalfMins);
    setEventLogs(logs => [
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        time: timeToUse,
        text,
        type
      },
      ...logs.slice(0, 25)
    ]);
  };

  // Controles del cronómetro de partido adaptados por categoría:
  // Infantil: 70 min (2x35) | Cadete: 80 min (2x40) | Juvenil/Senior: 90 min (2x45)
  // 1. Inicio de partido / 1ª parte: corre de 0 a medio tiempo más descuento
  const handleStartFirstHalf = () => {
    setChronoPhase('1t');
    if (chronoPhase === 'pre' || chronoSeconds >= catHalfMins * 60) {
      setChronoSeconds(0);
    }
    setIsChronoRunning(true);
    addEventLog('⏱️ Inicio de Partido / 1ª Parte (00:00)', 'cronometro', "0'");
    toast.success(`¡1ª Parte iniciada! Duración: ${catHalfMins} min`);
  };

  // 2. Fin 1ª parte / Descanso
  const handleEndFirstHalf = () => {
    setIsChronoRunning(false);
    setChronoPhase('descanso');
    const minStr = formatMatchMinute(chronoSeconds, '1t', catTotalMins, catHalfMins);
    addEventLog(`⏱️ Fin 1ª Parte - Descanso (${minStr})`, 'cronometro', minStr);
    toast.info(`Fin de la 1ª Parte (${minStr})`);
  };

  // 3. Inicio 2ª parte: arranca en el minuto exacto del medio tiempo de la categoría (35' Infantil, 40' Cadete, 45' Juvenil/Senior)
  const handleStartSecondHalf = () => {
    setChronoPhase('2t');
    setChronoSeconds(catHalfMins * 60); // Inicia exactamente en catHalfMins:00
    setIsChronoRunning(true);
    addEventLog(`⏱️ Inicio de 2ª Parte (Minuto ${catHalfMins}')`, 'cronometro', `${catHalfMins}'`);
    toast.success(`¡2ª Parte iniciada en el minuto ${catHalfMins}!`);
  };

  // 4. Final del partido (Fin 2ª parte)
  const handleEndMatch = () => {
    setIsChronoRunning(false);
    setChronoPhase('finalizado');
    const minStr = formatMatchMinute(chronoSeconds, '2t', catTotalMins, catHalfMins);
    addEventLog(`⏱️ Final del Partido (${minStr})`, 'cronometro', minStr);
    toast.success(`¡Partido Finalizado (${minStr})!`);
  };

  // Pausar / Reanudar rápido por interrupción de juego o lesión
  const handleTogglePause = () => {
    if (isChronoRunning) {
      setIsChronoRunning(false);
      const minStr = formatMatchMinute(chronoSeconds, chronoPhase, catTotalMins, catHalfMins);
      addEventLog(`⏸️ Tiempo detenido (${minStr})`, 'cronometro', minStr);
      toast.info(`Cronómetro pausado (${minStr})`);
    } else {
      setIsChronoRunning(true);
      const minStr = formatMatchMinute(chronoSeconds, chronoPhase, catTotalMins, catHalfMins);
      addEventLog(`▶️ Tiempo reanudado (${minStr})`, 'cronometro', minStr);
      toast.success(`Cronómetro en marcha (${minStr})`);
    }
  };

  // Determinar si estamos en la 2ª parte para el reinicio contextual (1T -> 0' / 2T -> catHalfMins')
  const isSecondHalf = chronoPhase === '2t' || chronoPhase === 'finalizado';

  // Estado para modal de confirmación de reinicio del cronómetro
  const [showResetConfirm, setShowResetConfirm] = useState(false);

  // Ajuste fino de minutos (+1m, -1m)
  const handleAdjustMinutes = (deltaMinutes: number) => {
    setChronoSeconds(prev => Math.max(0, prev + deltaMinutes * 60));
  };

  // Solicitar reinicio del cronómetro (diferenciando 1ª o 2ª parte)
  const handleRequestReset = () => {
    if (!isSecondHalf && chronoSeconds === 0 && chronoPhase === 'pre' && !isChronoRunning) {
      toast.info('El cronómetro de la 1ª parte ya se encuentra en 00:00 (Pre-partido)');
      return;
    }
    if (isSecondHalf && chronoSeconds === catHalfMins * 60 && !isChronoRunning) {
      toast.info(`El cronómetro de la 2ª parte ya se encuentra en el minuto ${catHalfMins}:00`);
      return;
    }
    setShowResetConfirm(true);
  };

  // Ejecutar reinicio del cronómetro:
  // - 1ª parte: vuelve a 00:00 (Pre-partido)
  // - 2ª parte: vuelve a catHalfMins:00 (segundo tiempo listo para iniciar)
  const executeResetChrono = (targetPhase?: '1t' | '2t') => {
    const target = targetPhase || (isSecondHalf ? '2t' : '1t');
    setIsChronoRunning(false);
    setShowResetConfirm(false);

    if (target === '2t') {
      setChronoPhase('2t');
      setChronoSeconds(catHalfMins * 60);
      addEventLog(`🔄 2ª Parte reiniciada al minuto ${catHalfMins}:00`, 'cronometro', `${catHalfMins}'`);
      toast.success(`2ª Parte reiniciada al minuto ${catHalfMins} (${catHalfMins}:00)`);
    } else {
      setChronoPhase('pre');
      setChronoSeconds(0);
      addEventLog('🔄 1ª Parte reiniciada al minuto 0 (00:00)', 'cronometro', "0'");
      toast.success('1ª Parte reiniciada al minuto 0 (00:00)');
    }
  };

  // Estado para modal de confirmación de reinicio COMPLETO a cero (volver a empezar el partido)
  const [showFullResetConfirm, setShowFullResetConfirm] = useState(false);

  // Ejecutar reseteo completo del partido a cero (cronómetro, marcador, jugadoras, minutos, eventos y sustituciones)
  const executeResetMatchToZero = () => {
    // 1. Cronómetro
    setIsChronoRunning(false);
    setChronoSeconds(0);
    setChronoPhase('pre');

    // 2. Marcador y totales de equipo
    setTeamTotals({
      goles_favor: 0,
      goles_contra: 0,
      asistencias: 0,
      recuperaciones_balon: 0,
      perdidas_balon: 0,
      corners_favor: 0,
      corners_contra: 0,
      faltas_favor: 0,
      faltas_contra: 0,
      tarjetas_amarillas: 0,
      tarjetas_rojas: 0
    });

    // 3. Sustituciones reseteadas
    setSubstitutions([]);

    // 4. Estadísticas de todas las jugadoras reseteadas a cero (conservando titularidad y posición)
    setPlayerStats(prev => prev.map(p => {
      const resetPosMap: Record<string, PlayerPositionStatRecord> = {};
      if (p.stats_por_posicion && Object.keys(p.stats_por_posicion).length > 0) {
        Object.keys(p.stats_por_posicion).forEach(posKey => {
          resetPosMap[posKey] = {
            minutos: 0,
            goles_metidos: 0,
            goles_encajados: 0,
            asistencias: 0,
            recuperaciones_balon: 0,
            perdidas_balon: 0,
            tarjetas_amarillas: 0,
            tarjetas_rojas: 0,
            faltas_favor: 0,
            faltas_contra: 0,
          };
        });
      } else {
        const activePos = p.posicionActiva || getDefaultCampoPosition(p.posicion);
        resetPosMap[activePos] = {
          minutos: 0,
          goles_metidos: 0,
          goles_encajados: 0,
          asistencias: 0,
          recuperaciones_balon: 0,
          perdidas_balon: 0,
          tarjetas_amarillas: 0,
          tarjetas_rojas: 0,
          faltas_favor: 0,
          faltas_contra: 0,
        };
      }

      return {
        ...p,
        minutos: 0,
        goles_metidos: 0,
        goles_encajados: 0,
        asistencias: 0,
        recuperaciones_balon: 0,
        perdidas_balon: 0,
        tarjetas_amarillas: 0,
        tarjetas_rojas: 0,
        corners_favor: 0,
        corners_contra: 0,
        faltas_favor: 0,
        faltas_contra: 0,
        stats_por_posicion: resetPosMap
      };
    }));

    // 5. Limpiar timeline de eventos
    setEventLogs([
      {
        id: 'reset-full-' + Date.now(),
        time: "00:00",
        text: "🔄 Partido y estadísticas restablecidos completamente a 0 - 0 (Listo para empezar)",
        type: 'cronometro'
      }
    ]);

    setShowFullResetConfirm(false);
    toast.success('¡Partido restablecido a cero! Todo preparado para empezar el partido de nuevo.');
  };

  // Valores calculados de tiempo para renderizado adaptado a la categoría
  const chronoDisplay = useMemo(() => {
    return getChronoDisplay(chronoSeconds, chronoPhase, isChronoRunning, catTotalMins, catHalfMins);
  }, [chronoSeconds, chronoPhase, isChronoRunning, catTotalMins, catHalfMins]);

  // Initialize data on match open - ALWAYS includes ALL players from team roster
  useEffect(() => {
    if (!isOpen || !match?.id) return;
    if (initializedMatchIdRef.current === String(match.id) && playerStats.length > 0) return;
    initializedMatchIdRef.current = String(match.id);
    // 1. Get convocadas IDs as strings for safe matching
    const convocadasRaw: any[] = 
      (match.convocatoria && Array.isArray(match.convocatoria) && match.convocatoria.length > 0)
        ? match.convocatoria
        : (match.estadisticas?.convocatoria && Array.isArray(match.estadisticas.convocatoria) && match.estadisticas.convocatoria.length > 0)
        ? match.estadisticas.convocatoria
        : [];

    const convokedIdSet = new Set<string>();
    const convokedNameSet = new Set<string>();

    convocadasRaw.forEach(item => {
      if (!item) return;
      if (typeof item === 'string' || typeof item === 'number') {
        const idStr = String(item).trim();
        convokedIdSet.add(idStr);
        const matchPlayer = allPlayers.find(ap => String(ap.id).trim() === idStr);
        if (matchPlayer) {
          const k = normalizePlayerNameKey(matchPlayer.nombre, matchPlayer.apellidos);
          if (k) convokedNameSet.add(k);
        }
      } else if (typeof item === 'object') {
        if (item.id) convokedIdSet.add(String(item.id).trim());
        const k = normalizePlayerNameKey(item.nombre, item.apellidos);
        if (k) convokedNameSet.add(k);
      }
    });

    // 2. Existing match stats if previously saved
    const existingStats: MatchPlayerStat[] = match.estadisticas?.jugadoras_stats || [];

    // Helper to check if a player was called up in the match convocatoria
    const isPlayerInConvocatoria = (p: any): boolean => {
      if (convocadasRaw.length === 0) return true; // If no convocatoria exists for this match, default to showing all players
      const pIdStr = String(p.id).trim();
      const pNormKey = normalizePlayerNameKey(p.nombre, p.apellidos);

      if (convokedIdSet.has(pIdStr)) return true;
      if (pNormKey && convokedNameSet.has(pNormKey)) return true;
      return false;
    };

    // 3. ONLY PLAYERS IN PLANTILLA:
    // Load deleted players list for the team
    const deletedKey = `team_deleted_players_${teamName}`;
    const deletedSaved = localStorage.getItem(deletedKey);
    const deletedPlayers: { id?: string; fullName: string }[] = deletedSaved ? JSON.parse(deletedSaved) : [];
    const isDeletedPlayer = (id: string, nombre: string, apellidos: string = '') => {
      const normKey = normalizePlayerNameKey(nombre, apellidos);
      const simpleFullName = `${(nombre || '').trim()} ${(apellidos || '').trim()}`.toLowerCase();
      return deletedPlayers.some(
        dp => (dp.id && dp.id === id) || dp.fullName === normKey || dp.fullName === simpleFullName
      );
    };

    // Filter, clean and deduplicate allPlayers by normalizePlayerNameKey
    const cleanRoster: any[] = [];
    const seenPlayerKeys = new Set<string>();

    allPlayers.forEach(p => {
      const cleanNombre = (p.nombre || '').trim();
      const cleanApellidos = (p.apellidos || '').trim() === 'Marta Pulido' ? 'Pulido' : (p.apellidos || '').trim();
      if (!cleanNombre) return;
      if (cleanNombre.toUpperCase() === 'JUGADORA' && (!cleanApellidos || cleanApellidos.toUpperCase() === 'JUGADORA')) return;
      const isDemo = (teamName || '').toUpperCase().includes('FEMENINO') && (cleanNombre === 'Carlos' || cleanNombre === 'Marcos' || (cleanNombre === 'Marina' && cleanApellidos === 'Sierra Garcia'));
      if (isDemo) return;
      if (isDeletedPlayer(String(p.id), cleanNombre, cleanApellidos)) return;

      const normKey = normalizePlayerNameKey(cleanNombre, cleanApellidos);
      if (!seenPlayerKeys.has(normKey)) {
        seenPlayerKeys.add(normKey);
        cleanRoster.push({
          ...p,
          nombre: cleanNombre,
          apellidos: cleanApellidos,
          foto_url: cleanPhotoUrl(p.foto_url)
        });
      }
    });

    // Fallback safeguard: if cleanRoster is empty, attempt to read directly from team_roster_
    if (cleanRoster.length === 0) {
      try {
        const localSaved = localStorage.getItem(`team_roster_${teamName}`);
        if (localSaved) {
          const parsed = JSON.parse(localSaved);
          if (Array.isArray(parsed)) {
            parsed.forEach(p => {
              const cleanNombre = (p.nombre || '').trim();
              const cleanApellidos = (p.apellidos || '').trim() === 'Marta Pulido' ? 'Pulido' : (p.apellidos || '').trim();
              if (!cleanNombre) return;
              if (cleanNombre.toUpperCase() === 'JUGADORA' && (!cleanApellidos || cleanApellidos.toUpperCase() === 'JUGADORA')) return;
              const isDemo = (teamName || '').toUpperCase().includes('FEMENINO') && (cleanNombre === 'Carlos' || cleanNombre === 'Marcos' || (cleanNombre === 'Marina' && cleanApellidos === 'Sierra Garcia'));
              if (isDemo) return;
              if (isDeletedPlayer(String(p.id), cleanNombre, cleanApellidos)) return;

              const normKey = normalizePlayerNameKey(cleanNombre, cleanApellidos);
              if (!seenPlayerKeys.has(normKey)) {
                seenPlayerKeys.add(normKey);
                cleanRoster.push({
                  ...p,
                  nombre: cleanNombre,
                  apellidos: cleanApellidos,
                  foto_url: cleanPhotoUrl(p.foto_url)
                });
              }
            });
          }
        }
      } catch {}
    }

    // SI EL PARTIDO TIENE CONVOCATORIA DEFINIDA, SOLO DEBEN SALIR LAS JUGADORAS CONVOCADAS
    const activeRoster: any[] = convocadasRaw.length > 0 
      ? cleanRoster.filter(p => isPlayerInConvocatoria(p))
      : cleanRoster;

    // Sort players primarily by dorsal (numeric)
    activeRoster.sort((a, b) => {
      const dorsalA = parseInt(a.dorsal) || 999;
      const dorsalB = parseInt(b.dorsal) || 999;
      return dorsalA - dorsalB;
    });

    const initialPlayerStats: MatchPlayerStat[] = activeRoster.map(p => {
      const pIdStr = String(p.id);
      const pNormKey = normalizePlayerNameKey(p.nombre, p.apellidos);

      // Find all existing records for this player in existingStats (matching by ID or name)
      const matchingStatsList = existingStats.filter(st => {
        if (String(st.playerId) === pIdStr) return true;
        if (isPlayerMatch(st, p)) return true;
        if (normalizePlayerNameKey(st.nombre, st.apellidos) === pNormKey) return true;
        return false;
      });

      // If multiple stats existed in old match saves, consolidate them into one
      let existing: MatchPlayerStat | undefined = matchingStatsList[0];
      if (matchingStatsList.length > 1) {
        let totalMins = 0;
        let totalGoles = 0;
        let totalGolesEnc = 0;
        let totalAsist = 0;
        let totalRecup = 0;
        let totalPerd = 0;
        let totalAmarillas = 0;
        let totalRojas = 0;
        let totalFaltasFav = 0;
        let totalFaltasCont = 0;
        let totalCornersFav = 0;
        let totalCornersCont = 0;
        let isTitular = false;
        let isSuplente = false;
        const mergedPosStats: Record<string, PlayerPositionStatRecord> = {};

        matchingStatsList.forEach(item => {
          if (item.titular) isTitular = true;
          if (item.suplente) isSuplente = true;
          totalMins = Math.max(totalMins, item.minutos || 0);
          totalGoles += item.goles_metidos || 0;
          totalGolesEnc += item.goles_encajados || 0;
          totalAsist += item.asistencias || 0;
          totalRecup += item.recuperaciones_balon || 0;
          totalPerd += item.perdidas_balon || 0;
          totalAmarillas += item.tarjetas_amarillas || 0;
          totalRojas += item.tarjetas_rojas || 0;
          totalFaltasFav += item.faltas_favor || 0;
          totalFaltasCont += item.faltas_contra || 0;
          totalCornersFav += item.corners_favor || 0;
          totalCornersCont += item.corners_contra || 0;

          if (item.stats_por_posicion) {
            Object.entries(item.stats_por_posicion).forEach(([pos, pstat]) => {
              if (!mergedPosStats[pos]) {
                mergedPosStats[pos] = { ...pstat };
              } else {
                mergedPosStats[pos].minutos = Math.max(mergedPosStats[pos].minutos || 0, pstat.minutos || 0);
                mergedPosStats[pos].goles_metidos = (mergedPosStats[pos].goles_metidos || 0) + (pstat.goles_metidos || 0);
                mergedPosStats[pos].goles_encajados = (mergedPosStats[pos].goles_encajados || 0) + (pstat.goles_encajados || 0);
                mergedPosStats[pos].asistencias = (mergedPosStats[pos].asistencias || 0) + (pstat.asistencias || 0);
                mergedPosStats[pos].recuperaciones_balon = (mergedPosStats[pos].recuperaciones_balon || 0) + (pstat.recuperaciones_balon || 0);
                mergedPosStats[pos].perdidas_balon = (mergedPosStats[pos].perdidas_balon || 0) + (pstat.perdidas_balon || 0);
                mergedPosStats[pos].tarjetas_amarillas = (mergedPosStats[pos].tarjetas_amarillas || 0) + (pstat.tarjetas_amarillas || 0);
                mergedPosStats[pos].tarjetas_rojas = (mergedPosStats[pos].tarjetas_rojas || 0) + (pstat.tarjetas_rojas || 0);
                mergedPosStats[pos].faltas_favor = (mergedPosStats[pos].faltas_favor || 0) + (pstat.faltas_favor || 0);
                mergedPosStats[pos].faltas_contra = (mergedPosStats[pos].faltas_contra || 0) + (pstat.faltas_contra || 0);
              }
            });
          }
        });

        existing = {
          ...matchingStatsList[0],
          titular: isTitular,
          suplente: isSuplente,
          minutos: totalMins,
          goles_metidos: totalGoles,
          goles_encajados: totalGolesEnc,
          asistencias: totalAsist,
          recuperaciones_balon: totalRecup,
          perdidas_balon: totalPerd,
          tarjetas_amarillas: totalAmarillas,
          tarjetas_rojas: totalRojas,
          faltas_favor: totalFaltasFav,
          faltas_contra: totalFaltasCont,
          corners_favor: totalCornersFav,
          corners_contra: totalCornersCont,
          stats_por_posicion: Object.keys(mergedPosStats).length > 0 ? mergedPosStats : matchingStatsList[0].stats_por_posicion
        };
      }

      // Check if player is convocada
      const isConv = true;

      // Direct lookup from scouting_local_players and team_roster to get 100% accurate ficha data
      let fichaPos = '';
      let fichaLat = '';
      let fichaApodo = '';
      let fichaDorsal = '';
      let fichaFoto = '';

      // 1. Scouting local players (Ficha oficial del jugador, IndexedDB-backed)
      try {
        const scList = getScoutingLocalPlayers();
        if (Array.isArray(scList) && scList.length > 0) {
          const scP = scList.find(sp => 
            String(sp.id) === pIdStr || 
            isPlayerMatch(sp, p) || 
            normalizePlayerNameKey(sp.nombre, sp.apellidos) === pNormKey
          );
          if (scP) {
            if (scP.posicion && scP.posicion !== 'Campo' && scP.posicion !== 'Jugadora') fichaPos = scP.posicion;
            if (scP.lateralidad) fichaLat = scP.lateralidad;
            if (scP.apodo) fichaApodo = scP.apodo;
            if (scP.dorsal) fichaDorsal = scP.dorsal;
            if (scP.foto_url) fichaFoto = scP.foto_url;
          }
        }
      } catch {}

      // 2. Team roster
      if (!fichaPos || !fichaFoto) {
        try {
          const trSaved = localStorage.getItem(`team_roster_${teamName}`);
          if (trSaved) {
            const trList: any[] = JSON.parse(trSaved);
            if (Array.isArray(trList)) {
              const trP = trList.find(tp => 
                String(tp.id) === pIdStr || 
                isPlayerMatch(tp, p) || 
                normalizePlayerNameKey(tp.nombre, tp.apellidos) === pNormKey
              );
              if (trP) {
                if (!fichaPos && trP.posicion && trP.posicion !== 'Campo' && trP.posicion !== 'Jugadora') fichaPos = trP.posicion;
                if (!fichaLat && trP.lateralidad) fichaLat = trP.lateralidad;
                if (!fichaApodo && trP.apodo) fichaApodo = trP.apodo;
                if (!fichaDorsal && trP.dorsal) fichaDorsal = trP.dorsal;
                if (!fichaFoto && trP.foto_url) fichaFoto = trP.foto_url;
              }
            }
          }
        } catch {}
      }

      // 3. JUGADORAS_ADJUNTAS
      if (!fichaPos || !fichaFoto) {
        const ojP = JUGADORAS_ADJUNTAS.find(oj => 
          String(oj.id) === pIdStr || 
          isPlayerMatch(oj, p) || 
          normalizePlayerNameKey(oj.nombre, oj.apellidos) === pNormKey
        );
        if (ojP) {
          if (!fichaPos && ojP.posicion) fichaPos = ojP.posicion;
          if (!fichaLat && ojP.lateralidad) fichaLat = ojP.lateralidad;
          if (!fichaDorsal && ojP.dorsal) fichaDorsal = ojP.dorsal;
          if (!fichaFoto && ojP.foto_url) fichaFoto = ojP.foto_url;
        }
      }

      // Source player resolution for photo, apodo, position & dorsal
      const sourcePlayer = allPlayers.find(ap => 
        String(ap.id) === pIdStr || 
        isPlayerMatch(ap, p) || 
        normalizePlayerNameKey(ap.nombre, ap.apellidos) === pNormKey
      );
      const playerPhoto = cleanPhotoUrl(p.foto_url || fichaFoto || sourcePlayer?.foto_url || (existing as any)?.foto_url || '');
      const playerApodo = (p.apodo || fichaApodo || sourcePlayer?.apodo || (existing as any)?.apodo || '').trim();

      // Respect registered position from ficha:
      const registeredPos = fichaPos 
        || (p.posicion && p.posicion !== 'Campo' && p.posicion !== 'Jugadora' ? p.posicion : '')
        || (sourcePlayer?.posicion && sourcePlayer.posicion !== 'Campo' && sourcePlayer.posicion !== 'Jugadora' ? sourcePlayer.posicion : '')
        || (existing?.posicion && existing.posicion !== 'Campo' && existing.posicion !== 'Jugadora' ? existing.posicion : '')
        || 'Campo';

      const playerLateralidad = fichaLat || (p as any).lateralidad || (sourcePlayer as any)?.lateralidad || '';
      const defaultTacticalPos = getDefaultCampoPosition(registeredPos, playerLateralidad);
      
      // Keep existing.posicionActiva ONLY if it matches the role category of the player's registered position in ficha
      const registeredRole = getPlayerRoleCategory(registeredPos);
      const existingActiveRole = existing?.posicionActiva ? getPlayerRoleCategory(existing.posicionActiva) : null;
      
      const activeTacticalPos = (existingActiveRole && existingActiveRole === registeredRole && existing?.posicionActiva)
        ? existing.posicionActiva
        : defaultTacticalPos;

      const existingPosStats = existing?.stats_por_posicion;

      let statsPorPosicion: Record<string, PlayerPositionStatRecord> = {};
      if (existingPosStats && Object.keys(existingPosStats).length > 0) {
        statsPorPosicion = { ...existingPosStats };
      } else {
        statsPorPosicion = {
          [activeTacticalPos]: {
            minutos: existing?.minutos ?? (match.estado === 'Finalizado' ? catTotalMins : 0),
            goles_metidos: existing?.goles_metidos ?? 0,
            goles_encajados: existing?.goles_encajados ?? 0,
            asistencias: existing?.asistencias ?? 0,
            recuperaciones_balon: existing?.recuperaciones_balon ?? 0,
            perdidas_balon: existing?.perdidas_balon ?? 0,
            tarjetas_amarillas: existing?.tarjetas_amarillas ?? 0,
            tarjetas_rojas: existing?.tarjetas_rojas ?? 0,
            faltas_favor: existing?.faltas_favor ?? 0,
            faltas_contra: existing?.faltas_contra ?? 0,
          }
        };
      }

      return {
        playerId: pIdStr,
        nombre: p.nombre || '',
        apellidos: p.apellidos || '',
        apodo: playerApodo,
        foto_url: playerPhoto,
        dorsal: p.dorsal || sourcePlayer?.dorsal || '',
        posicion: registeredPos,
        posicionActiva: activeTacticalPos,
        stats_por_posicion: statsPorPosicion,
        titular: existing ? !!existing.titular : false,
        suplente: existing ? !!existing.suplente : false,
        minutos: existing?.minutos ?? (match.estado === 'Finalizado' ? catTotalMins : 0),
        goles_metidos: existing?.goles_metidos ?? 0,
        goles_encajados: existing?.goles_encajados ?? 0,
        asistencias: existing?.asistencias ?? 0,
        recuperaciones_balon: existing?.recuperaciones_balon ?? 0,
        perdidas_balon: existing?.perdidas_balon ?? 0,
        tarjetas_amarillas: existing?.tarjetas_amarillas ?? 0,
        tarjetas_rojas: existing?.tarjetas_rojas ?? 0,
        corners_favor: existing?.corners_favor ?? 0,
        corners_contra: existing?.corners_contra ?? 0,
        faltas_favor: existing?.faltas_favor ?? 0,
        faltas_contra: existing?.faltas_contra ?? 0,
        isConvocada: isConv
      };
    });

    setPlayerStats(initialPlayerStats);

    // Initial filter selection: if match already has starting titulares, default directly to 'campo' (on-field 11)
    const startingTitulares = initialPlayerStats.filter(p => p.titular);
    if (startingTitulares.length > 0) {
      setRosterFilter('campo');
      setSelectedPlayerId(startingTitulares[0].playerId);
    } else if (convokedIdSet.size > 0 && initialPlayerStats.some(p => p.isConvocada)) {
      setRosterFilter('convocadas');
      const firstConv = initialPlayerStats.find(p => p.isConvocada);
      if (firstConv) {
        setSelectedPlayerId(firstConv.playerId);
      } else if (initialPlayerStats.length > 0) {
        setSelectedPlayerId(initialPlayerStats[0].playerId);
      }
    } else {
      setRosterFilter('todas');
      if (initialPlayerStats.length > 0) {
        setSelectedPlayerId(initialPlayerStats[0].playerId);
      }
    }

    // Initialize team totals
    const existingTotals = match.estadisticas?.totales_equipo;
    const sumGolesF = initialPlayerStats.reduce((a, b) => a + (b.goles_metidos || 0), 0);
    const sumGolesC = initialPlayerStats.reduce((a, b) => a + (b.goles_encajados || 0), 0);
    const sumAsist = initialPlayerStats.reduce((a, b) => a + (b.asistencias || 0), 0);
    const sumRec = initialPlayerStats.reduce((a, b) => a + (b.recuperaciones_balon || 0), 0);
    const sumPer = initialPlayerStats.reduce((a, b) => a + (b.perdidas_balon || 0), 0);
    const sumCF = initialPlayerStats.reduce((a, b) => a + (b.corners_favor || 0), 0);
    const sumCC = initialPlayerStats.reduce((a, b) => a + (b.corners_contra || 0), 0);
    const sumFF = initialPlayerStats.reduce((a, b) => a + (b.faltas_favor || 0), 0);
    const sumFC = initialPlayerStats.reduce((a, b) => a + (b.faltas_contra || 0), 0);
    const sumTA = initialPlayerStats.reduce((a, b) => a + (b.tarjetas_amarillas || 0), 0);
    const sumTR = initialPlayerStats.reduce((a, b) => a + (b.tarjetas_rojas || 0), 0);

    // Goles a favor y en contra:
    // 1. Si el partido tiene goles_favor explícito (incluso 0), se respeta la decisión del usuario.
    // 2. Si las jugadoras tienen goles registrados en el partido, el total es al menos esa suma.
    // 3. Si el partido está Programado o sin goles, se inicializa limpiamente en 0 - 0.
    let initialGolesF = 0;
    if (match.goles_favor !== undefined && match.goles_favor !== null) {
      initialGolesF = Math.max(match.goles_favor, sumGolesF);
    } else if (match.estado === 'Finalizado' && existingTotals?.goles_favor !== undefined && existingTotals?.goles_favor !== null) {
      initialGolesF = Math.max(existingTotals.goles_favor, sumGolesF);
    } else {
      initialGolesF = sumGolesF;
    }

    let initialGolesC = 0;
    if (match.goles_contra !== undefined && match.goles_contra !== null) {
      initialGolesC = Math.max(match.goles_contra, sumGolesC);
    } else if (match.estado === 'Finalizado' && existingTotals?.goles_contra !== undefined && existingTotals?.goles_contra !== null) {
      initialGolesC = Math.max(existingTotals.goles_contra, sumGolesC);
    } else {
      initialGolesC = sumGolesC;
    }

    setTeamTotals({
      goles_favor: initialGolesF,
      goles_contra: initialGolesC,
      asistencias: Math.max(sumAsist, existingTotals?.asistencias ?? 0),
      recuperaciones_balon: Math.max(sumRec, existingTotals?.recuperaciones_balon ?? 0),
      perdidas_balon: Math.max(sumPer, existingTotals?.perdidas_balon ?? 0),
      corners_favor: Math.max(sumCF, existingTotals?.corners_favor ?? 0),
      corners_contra: Math.max(sumCC, existingTotals?.corners_contra ?? 0),
      faltas_favor: Math.max(sumFF, existingTotals?.faltas_favor ?? 0),
      faltas_contra: Math.max(sumFC, existingTotals?.faltas_contra ?? 0),
      tarjetas_amarillas: Math.max(sumTA, existingTotals?.tarjetas_amarillas ?? 0),
      tarjetas_rojas: Math.max(sumTR, existingTotals?.tarjetas_rojas ?? 0)
    });

    // 4. Initialize existing substitutions
    const existingCambios: any[] = match.estadisticas?.cambios || [];
    const initialCambios: MatchSubstitution[] = existingCambios.map((c: any, idx: number) => ({
      id: c.id || `sub-${idx}-${c.minuto || 45}`,
      saleId: String(c.saleId),
      saleNombre: c.saleNombre || '',
      saleDorsal: String(c.saleDorsal || ''),
      salePosicion: c.salePosicion || '',
      entraId: String(c.entraId),
      entraNombre: c.entraNombre || '',
      entraDorsal: String(c.entraDorsal || ''),
      posicionEntra: c.posicionEntra || '',
      minuto: Number(c.minuto) || 0,
      minutoStr: c.minutoStr || `${c.minuto}'`,
      timestamp: c.timestamp || ''
    }));
    setSubstitutions(initialCambios);
  }, [match, allPlayers, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    const refreshPlayerStatsFromScouting = () => {
      if (cancelled) return;
      const scList = getScoutingLocalPlayers();
      if (!Array.isArray(scList) || scList.length === 0) return;

      setPlayerStats((prev) => {
        if (prev.length === 0) return prev;
        let changed = false;
        const next = prev.map((st) => {
          const pNormKey = normalizePlayerNameKey(st.nombre, st.apellidos);
          const scP = scList.find(
            (sp) =>
              String(sp.id) === String(st.playerId) ||
              isPlayerMatch(sp, st) ||
              normalizePlayerNameKey(sp.nombre, sp.apellidos) === pNormKey
          );
          if (!scP) return st;

          const nextFoto = scP.foto_url ? cleanPhotoUrl(scP.foto_url) : st.foto_url;
          const nextApodo = scP.apodo !== undefined ? String(scP.apodo || '').trim() : st.apodo;
          const nextDorsal = scP.dorsal ? String(scP.dorsal) : st.dorsal;
          const nextPos =
            scP.posicion && scP.posicion !== 'Campo' && scP.posicion !== 'Jugadora'
              ? scP.posicion
              : st.posicion;

          if (
            nextFoto !== st.foto_url ||
            nextApodo !== st.apodo ||
            nextDorsal !== st.dorsal ||
            nextPos !== st.posicion
          ) {
            changed = true;
            return {
              ...st,
              foto_url: nextFoto,
              apodo: nextApodo,
              dorsal: nextDorsal,
              posicion: nextPos,
            };
          }
          return st;
        });
        return changed ? next : prev;
      });
    };

    ensureScoutingPlayersHydrated()
      .then(() => {
        refreshPlayerStatsFromScouting();
      })
      .catch(() => {});

    window.addEventListener(SCOUTING_PLAYERS_UPDATED_EVENT, refreshPlayerStatsFromScouting);
    window.addEventListener('player-updated', refreshPlayerStatsFromScouting);
    return () => {
      cancelled = true;
      window.removeEventListener(SCOUTING_PLAYERS_UPDATED_EVENT, refreshPlayerStatsFromScouting);
      window.removeEventListener('player-updated', refreshPlayerStatsFromScouting);
    };
  }, [isOpen]);

  // Handler to switch player active position on field
  const handlePositionChange = (playerId: string, newPos: string) => {
    const targetPlayer = playerStats.find(p => p.playerId === playerId);
    if (!targetPlayer) return;

    setPlayerStats(prev => prev.map(p => {
      if (p.playerId !== playerId) return p;
      const currentPosStats = { ...(p.stats_por_posicion || {}) };
      if (!currentPosStats[newPos]) {
        currentPosStats[newPos] = {
          minutos: p.minutos ?? 0,
          goles_metidos: 0,
          goles_encajados: 0,
          asistencias: 0,
          recuperaciones_balon: 0,
          perdidas_balon: 0,
          tarjetas_amarillas: 0,
          tarjetas_rojas: 0,
          faltas_favor: 0,
          faltas_contra: 0
        };
      }
      return {
        ...p,
        posicionActiva: newPos,
        stats_por_posicion: currentPosStats
      };
    }));

    addEventLog(`📍 ${targetPlayer.nombre} #${targetPlayer.dorsal} jugando como ${newPos}`, 'posicion');
  };

  // Realizar sustitución en el campo: actualiza lista de cambios, minutos de ambas jugadoras y su posición táctica
  const handleExecuteSubstitution = (newSub: MatchSubstitution) => {
    setSubstitutions(prev => [...prev, newSub]);

    const estimatedTotalMins = catTotalMins;
    const subMin = Math.max(1, newSub.minuto);

    setPlayerStats(prev => prev.map(p => {
      // 1. Jugadora que SALE
      if (p.playerId === newSub.saleId) {
        const activePos = p.posicionActiva || newSub.salePosicion;
        const currentPosStats = { ...(p.stats_por_posicion || {}) };
        const posRecord = { ...(currentPosStats[activePos] || {}) };
        
        // Asignar minutos jugados hasta el momento del cambio
        const minsPlayed = subMin;
        posRecord.minutos = minsPlayed;
        currentPosStats[activePos] = posRecord;

        return {
          ...p,
          suplente: true,
          minutos: minsPlayed,
          stats_por_posicion: currentPosStats
        };
      }

      // 2. Jugadora que ENTRA
      if (p.playerId === newSub.entraId) {
        const newPos = newSub.posicionEntra || newSub.salePosicion;
        const currentPosStats = { ...(p.stats_por_posicion || {}) };
        const posRecord = { ...(currentPosStats[newPos] || {}) };

        // Minutos restantes estimados
        const minsRemaining = Math.max(1, estimatedTotalMins - subMin);
        posRecord.minutos = minsRemaining;
        currentPosStats[newPos] = posRecord;

        return {
          ...p,
          posicionActiva: newPos,
          minutos: minsRemaining,
          stats_por_posicion: currentPosStats
        };
      }

      return p;
    }));

    // Auto-seleccionar la jugadora entrante para que esté inmediatamente accesible en Registro Rápido
    setSelectedPlayerId(newSub.entraId);

    // Registro cronológico oficial en el timeline del partido
    addEventLog(
      `🔄 CAMBIO (Min ${newSub.minutoStr}): Sale #${newSub.saleDorsal} ${newSub.saleNombre} (${newSub.salePosicion}) ➔ Entra #${newSub.entraDorsal} ${newSub.entraNombre} (${newSub.posicionEntra})`,
      'cambio',
      newSub.minutoStr
    );

    toast.success(`Cambio en Min ${newSub.minutoStr}: Entra ${newSub.entraNombre} por ${newSub.saleNombre} (${newSub.posicionEntra})`);
  };

  // Deshacer / Eliminar una sustitución registrada
  const handleRemoveSubstitution = (subId: string) => {
    const subToRemove = substitutions.find(s => s.id === subId);
    if (!subToRemove) return;

    setSubstitutions(prev => prev.filter(s => s.id !== subId));

    // Restaurar minutos y roles
    setPlayerStats(prev => prev.map(p => {
      if (p.playerId === subToRemove.saleId) {
        const activePos = p.posicionActiva || subToRemove.salePosicion;
        const currentPosStats = { ...(p.stats_por_posicion || {}) };
        const posRecord = { ...(currentPosStats[activePos] || {}) };
        const restoredMins = p.titular ? 80 : 0;
        posRecord.minutos = restoredMins;
        currentPosStats[activePos] = posRecord;
        return {
          ...p,
          suplente: !p.titular,
          minutos: restoredMins,
          stats_por_posicion: currentPosStats
        };
      }
      if (p.playerId === subToRemove.entraId) {
        const activePos = p.posicionActiva || subToRemove.posicionEntra;
        const currentPosStats = { ...(p.stats_por_posicion || {}) };
        const posRecord = { ...(currentPosStats[activePos] || {}) };
        posRecord.minutos = 0;
        currentPosStats[activePos] = posRecord;
        return {
          ...p,
          suplente: true,
          minutos: 0,
          stats_por_posicion: currentPosStats
        };
      }
      return p;
    }));

    addEventLog(`🗑️ Cambio deshecho: #${subToRemove.entraDorsal} ${subToRemove.entraNombre} por #${subToRemove.saleDorsal} ${subToRemove.saleNombre}`, 'cambio');
    toast.info('Sustitución eliminada');
  };

  // Adjust minutes directly for the active position
  const adjustPositionMinutes = (playerId: string, delta: number) => {
    const targetPlayer = playerStats.find(p => p.playerId === playerId);
    if (!targetPlayer) return;

    const activePos = targetPlayer.posicionActiva || getDefaultCampoPosition(targetPlayer.posicion);
    const posMap: Record<string, PlayerPositionStatRecord> = { ...(targetPlayer.stats_por_posicion || {}) };
    const currentPosData: PlayerPositionStatRecord = { ...(posMap[activePos] || {}) };

    const currentMins = Number(currentPosData.minutos || 0);
    const newMins = Math.max(0, currentMins + delta);
    if (newMins === currentMins && delta < 0) return;

    currentPosData.minutos = newMins;
    posMap[activePos] = currentPosData;

    // Recalculate total minutes for player across all positions
    const sumMins = Object.values(posMap).reduce((acc, posRec) => {
      return acc + (Number(posRec.minutos) || 0);
    }, 0);

    addEventLog(`${delta > 0 ? '+' : ''}${delta} min ⏱️ (${targetPlayer.nombre} #${targetPlayer.dorsal} • ${activePos})`, 'minutos');

    const nextStats = playerStats.map(p => {
      if (p.playerId !== playerId) return p;
      return {
        ...p,
        stats_por_posicion: posMap,
        minutos: sumMins
      };
    });

    setPlayerStats(nextStats);
  };

  // Handler to adjust player stat according to the currently selected active position
  const adjustPlayerStat = (playerId: string, category: StatCategory, delta: number) => {
    const targetPlayer = playerStats.find(p => p.playerId === playerId);
    if (!targetPlayer) return;

    const activePos = targetPlayer.posicionActiva || getDefaultCampoPosition(targetPlayer.posicion);
    const posMap: Record<string, PlayerPositionStatRecord> = { ...(targetPlayer.stats_por_posicion || {}) };
    const currentPosData: PlayerPositionStatRecord = { ...(posMap[activePos] || {}) };

    const currentValInPos = Number(currentPosData[category as keyof PlayerPositionStatRecord] || 0);
    const newValInPos = Math.max(0, currentValInPos + delta);
    if (newValInPos === currentValInPos && delta < 0) return;

    currentPosData[category as keyof PlayerPositionStatRecord] = newValInPos;
    posMap[activePos] = currentPosData;

    // Recalculate player total sum across all occupied positions for this category
    const sumForCategory = Object.values(posMap).reduce((acc, posRec) => {
      return acc + (Number(posRec[category as keyof PlayerPositionStatRecord]) || 0);
    }, 0);

    const catNames: Record<StatCategory, string> = {
      goles_metidos: 'Gol a favor ⚽',
      goles_encajados: 'Gol en contra 🥅',
      asistencias: 'Asistencia de gol 🎯',
      recuperaciones_balon: 'Recuperación ⚡',
      perdidas_balon: 'Pérdida de balón ⚠️',
      tarjetas_amarillas: 'Tarjeta amarilla 🟨',
      tarjetas_rojas: 'Tarjeta roja 🟥',
      corners_favor: 'Córner a favor 🚩',
      corners_contra: 'Córner en contra 🚩',
      faltas_favor: 'Falta provocada 🛡️',
      faltas_contra: 'Falta cometida ⚠️',
      minutos: 'Minutos ⏱️'
    };

    if (delta > 0) {
      addEventLog(`+${delta} ${catNames[category]} (${targetPlayer.nombre} #${targetPlayer.dorsal} • ${activePos})`, category);
    } else if (delta < 0 && currentValInPos > 0) {
      addEventLog(`${delta} ${catNames[category]} (${targetPlayer.nombre} #${targetPlayer.dorsal} • ${activePos})`, category);
    }

    const nextStats = playerStats.map(p => {
      if (p.playerId !== playerId) return p;
      return {
        ...p,
        stats_por_posicion: posMap,
        [category]: sumForCategory
      };
    });

    setPlayerStats(nextStats);
    recalcTeamTotals(nextStats, category, delta);
  };

  // Handler to toggle player starting role (Titular vs Suplente)
  const setPlayerRole = (playerId: string, role: 'titular' | 'suplente') => {
    const targetPlayer = playerStats.find(p => p.playerId === playerId);
    if (!targetPlayer) return;

    const isCurrentlyTitular = !!targetPlayer.titular;
    const isCurrentlySuplente = !!targetPlayer.suplente;

    let newTitular = false;
    let newSuplente = false;

    if (role === 'titular') {
      if (!isCurrentlyTitular) {
        const currentTitulares = playerStats.filter(p => p.titular).length;
        if (currentTitulares >= 11) {
          toast.warning('⚠️ Aviso: ¡Ya tienes 11 jugadoras puestas de titulares! (Once inicial completo). Desmarca una titular antes de agregar otra.');
          return;
        }
        if (currentTitulares + 1 === 11) {
          toast.success('★ ¡Aviso: Once inicial completo! Ya tienes 11 jugadoras puestas de titulares.');
        }
        newTitular = true;
        newSuplente = false;
      } else {
        newTitular = false;
        newSuplente = false;
      }
    } else if (role === 'suplente') {
      newSuplente = !isCurrentlySuplente;
      newTitular = false;
    }

    const roleLabel = newTitular ? 'Titular ★' : newSuplente ? 'Suplente 🔄' : 'Sin rol';
    addEventLog(`${targetPlayer.nombre} #${targetPlayer.dorsal} marcado como ${roleLabel}`, 'rol');

    const activePos = targetPlayer.posicionActiva || getDefaultCampoPosition(targetPlayer.posicion);
    const posMap: Record<string, PlayerPositionStatRecord> = { ...(targetPlayer.stats_por_posicion || {}) };
    const currentPosData: PlayerPositionStatRecord = { ...(posMap[activePos] || {}) };

    let assignedMinutos = targetPlayer.minutos ?? 0;
    if (newTitular && (!targetPlayer.minutos || targetPlayer.minutos === 0)) {
      assignedMinutos = catTotalMins;
      currentPosData.minutos = catTotalMins;
      posMap[activePos] = currentPosData;
    }

    const nextStats = playerStats.map(p => {
      if (p.playerId !== playerId) return p;
      return {
        ...p,
        titular: newTitular,
        suplente: newSuplente,
        stats_por_posicion: posMap,
        minutos: assignedMinutos
      };
    });

    setPlayerStats(nextStats);
  };

  // Quick helper to automatically assign 11 starters from convocadas or team roster
  const handleAutoAssignTitulares = () => {
    const convocadas = playerStats.filter(p => p.isConvocada);
    const pool = convocadas.length >= 11 ? convocadas : playerStats;
    const first11Ids = new Set(pool.slice(0, 11).map(p => p.playerId));

    const nextStats = playerStats.map(p => {
      const isTit = first11Ids.has(p.playerId);
      const activePos = p.posicionActiva || getDefaultCampoPosition(p.posicion);
      const posMap = { ...(p.stats_por_posicion || {}) };
      const currentPosData = { ...(posMap[activePos] || {}) };
      let assignedMins = p.minutos ?? 0;
      if (isTit && (!p.minutos || p.minutos === 0)) {
        assignedMins = catTotalMins;
        currentPosData.minutos = catTotalMins;
        posMap[activePos] = currentPosData;
      }
      return {
        ...p,
        titular: isTit,
        suplente: isTit ? false : p.suplente,
        minutos: assignedMins,
        stats_por_posicion: posMap
      };
    });

    setPlayerStats(nextStats);
    setRosterFilter('titulares');
    if (pool.length > 0) {
      setSelectedPlayerId(pool[0].playerId);
    }
    addEventLog('★ 11 Titulares asignadas automáticamente al Once Inicial', 'rol');
    toast.success('★ ¡11 Titulares asignadas al Once Inicial!');
  };

  // Team totals direct adjustment
  const adjustTeamTotal = (key: keyof MatchTotals, delta: number) => {
    const currentVal = teamTotals[key] || 0;
    const newVal = Math.max(0, currentVal + delta);
    if (newVal === currentVal && delta < 0) return;

    const teamCatNames: Record<string, string> = {
      corners_favor: 'Córner a favor 🚩',
      corners_contra: 'Córner en contra 🚩',
      faltas_favor: 'Falta a favor 🛡️',
      faltas_contra: 'Falta en contra ⚠️',
      goles_favor: 'Gol a favor ⚽',
      goles_contra: 'Gol en contra 🥅',
      asistencias: 'Asistencia 🎯',
      recuperaciones_balon: 'Recuperación ⚡',
      perdidas_balon: 'Pérdida de balón ⚠️',
      tarjetas_amarillas: 'Tarjeta amarilla 🟨',
      tarjetas_rojas: 'Tarjeta roja 🟥'
    };

    if (delta > 0) {
      addEventLog(`+1 ${teamCatNames[key] || key} (Equipo)`, key as any);
    } else if (delta < 0 && currentVal > 0) {
      addEventLog(`-1 ${teamCatNames[key] || key} (Equipo)`, key as any);
    }

    setTeamTotals(prev => ({
      ...prev,
      [key]: newVal
    }));
  };

  // Recalculate totals from players
  const recalcTeamTotals = (currentStats: MatchPlayerStat[], changedCategory?: StatCategory, delta?: number) => {
    const sumGolesF = currentStats.reduce((a, b) => a + (b.goles_metidos || 0), 0);
    const sumGolesC = currentStats.reduce((a, b) => a + (b.goles_encajados || 0), 0);
    const sumAsist = currentStats.reduce((a, b) => a + (b.asistencias || 0), 0);
    const sumRec = currentStats.reduce((a, b) => a + (b.recuperaciones_balon || 0), 0);
    const sumPer = currentStats.reduce((a, b) => a + (b.perdidas_balon || 0), 0);
    const sumCF = currentStats.reduce((a, b) => a + (b.corners_favor || 0), 0);
    const sumCC = currentStats.reduce((a, b) => a + (b.corners_contra || 0), 0);
    const sumFF = currentStats.reduce((a, b) => a + (b.faltas_favor || 0), 0);
    const sumFC = currentStats.reduce((a, b) => a + (b.faltas_contra || 0), 0);
    const sumTA = currentStats.reduce((a, b) => a + (b.tarjetas_amarillas || 0), 0);
    const sumTR = currentStats.reduce((a, b) => a + (b.tarjetas_rojas || 0), 0);

    setTeamTotals(prev => {
      let nextGolesF = prev.goles_favor;
      let nextGolesC = prev.goles_contra;

      if (changedCategory === 'goles_metidos') {
        if (delta !== undefined && delta < 0) {
          // El usuario eliminó o restó un gol a una jugadora
          nextGolesF = Math.max(0, Math.max(sumGolesF, prev.goles_favor + delta));
          if (sumGolesF === 0) nextGolesF = 0;
        } else if (delta !== undefined && delta > 0) {
          nextGolesF = Math.max(sumGolesF, prev.goles_favor + delta);
        } else {
          nextGolesF = sumGolesF;
        }
      } else if (sumGolesF > 0) {
        nextGolesF = Math.max(prev.goles_favor, sumGolesF);
      }

      if (changedCategory === 'goles_encajados') {
        if (delta !== undefined && delta < 0) {
          // El usuario eliminó o restó un gol encajado a la portera
          nextGolesC = Math.max(0, Math.max(sumGolesC, prev.goles_contra + delta));
          if (sumGolesC === 0) nextGolesC = 0;
        } else if (delta !== undefined && delta > 0) {
          nextGolesC = Math.max(sumGolesC, prev.goles_contra + delta);
        } else {
          nextGolesC = sumGolesC;
        }
      } else if (sumGolesC > 0) {
        nextGolesC = Math.max(prev.goles_contra, sumGolesC);
      }

      const nextCollective = (
        cat: StatCategory,
        prevVal: number,
        sumVal: number
      ) => {
        if (changedCategory === cat && delta !== undefined) {
          return Math.max(0, Math.max(sumVal, prevVal + delta));
        }
        return Math.max(prevVal, sumVal);
      };

      return {
        ...prev,
        goles_favor: nextGolesF,
        goles_contra: nextGolesC,
        asistencias: nextCollective('asistencias', prev.asistencias, sumAsist),
        recuperaciones_balon: nextCollective('recuperaciones_balon', prev.recuperaciones_balon, sumRec),
        perdidas_balon: nextCollective('perdidas_balon', prev.perdidas_balon, sumPer),
        corners_favor: nextCollective('corners_favor', prev.corners_favor, sumCF),
        corners_contra: nextCollective('corners_contra', prev.corners_contra, sumCC),
        faltas_favor: nextCollective('faltas_favor', prev.faltas_favor, sumFF),
        faltas_contra: nextCollective('faltas_contra', prev.faltas_contra, sumFC),
        tarjetas_amarillas: nextCollective('tarjetas_amarillas', prev.tarjetas_amarillas, sumTA),
        tarjetas_rojas: nextCollective('tarjetas_rojas', prev.tarjetas_rojas, sumTR)
      };
    });
  };

  // Reset all goals in the match (both team totals and all individual player stats)
  const handleResetAllGoals = () => {
    setTeamTotals(prev => ({
      ...prev,
      goles_favor: 0,
      goles_contra: 0
    }));

    setPlayerStats(prev => prev.map(p => {
      const posMap: Record<string, PlayerPositionStatRecord> = {};
      if (p.stats_por_posicion) {
        Object.entries(p.stats_por_posicion).forEach(([posKey, posRec]) => {
          posMap[posKey] = {
            ...(posRec as any),
            goles_metidos: 0,
            goles_encajados: 0
          };
        });
      }
      return {
        ...p,
        goles_metidos: 0,
        goles_encajados: 0,
        stats_por_posicion: posMap
      };
    }));

    addEventLog('🧹 Marcador y goles de jugadoras restablecidos a 0 - 0', 'goles_favor');
    toast.success('¡Goles eliminados! Marcador restablecido a 0 - 0');
  };

  // Save handler
  const handleSaveAndSync = async () => {
    // Strip data: base64 photos before persistence to prevent localStorage QuotaExceededError and Firestore 1MB limit errors
    const sanitizedPlayerStats = playerStats.map(({ foto_url, ...rest }) => {
      if (typeof foto_url === 'string' && foto_url && !foto_url.startsWith('data:')) {
        return { ...rest, foto_url };
      }
      return rest;
    });

    const hasScoreOrStats =
      teamTotals.goles_favor > 0 ||
      teamTotals.goles_contra > 0 ||
      sanitizedPlayerStats.some(
        (s) =>
          (s.goles_metidos || 0) > 0 ||
          (s.goles_encajados || 0) > 0 ||
          (s.asistencias || 0) > 0 ||
          (s.tarjetas_amarillas || 0) > 0 ||
          (s.tarjetas_rojas || 0) > 0 ||
          (s.recuperaciones_balon || 0) > 0 ||
          (s.perdidas_balon || 0) > 0 ||
          (s.minutos || 0) > 0
      );

    const updatedMatch = {
      ...match,
      goles_favor: teamTotals.goles_favor,
      goles_contra: teamTotals.goles_contra,
      estado: chronoPhase === 'finalizado' ? 'Finalizado' : match.estado,
      _updatedAtMs: Date.now(),
      estadisticas: {
        ...(match.estadisticas || {}),
        jugadoras_stats: sanitizedPlayerStats,
        cambios: substitutions,
        totales_equipo: teamTotals,
        has_live_stats: hasScoreOrStats,
        minutos_control: {
          ...(match.estadisticas?.minutos_control || {}),
          manualMinutesEnteredAtMs: Date.now(),
        },
        cronometro: {
          seconds: chronoSeconds,
          phase: chronoPhase,
          isRunning: isChronoRunning
        }
      }
    };

    try {
      await onSaveMatch(updatedMatch);
      toast.success('¡Estadísticas y marcador guardados y sincronizados correctamente!');
      onClose();
    } catch (err) {
      console.error('Error guardando estadísticas del partido:', err);
      toast.error('Error al guardar las estadísticas del partido.');
    }
  };

  // Set of players currently on the pitch taking into account starting titulares and chronological substitutions
  const { currentOnFieldIds, playerSubMap } = useMemo(() => {
    const onField = new Set<string>();
    const subMap = new Map<string, { type: 'entra' | 'sale'; minuteStr: string; sub: MatchSubstitution }>();

    // 1. Initial titulares (starters)
    playerStats.forEach(p => {
      if (p.titular) {
        onField.add(p.playerId);
      }
    });

    // 2. If fewer than 11 titulares are set, auto-complete up to 11 like Campograma does
    if (onField.size < 11) {
      const candidates = playerStats
        .filter(p => !onField.has(p.playerId))
        .sort((a, b) => {
          const scoreA = (a.isConvocada ? 4 : 0) + (!a.suplente ? 2 : 0) + ((a.minutos ?? 0) > 0 ? 1 : 0);
          const scoreB = (b.isConvocada ? 4 : 0) + (!b.suplente ? 2 : 0) + ((b.minutos ?? 0) > 0 ? 1 : 0);
          return scoreB - scoreA;
        });

      for (const cand of candidates) {
        if (onField.size >= 11) break;
        onField.add(cand.playerId);
      }
    }

    // 3. Apply substitutions chronologically:
    substitutions.forEach(sub => {
      onField.delete(sub.saleId);
      onField.add(sub.entraId);
      subMap.set(sub.saleId, { type: 'sale', minuteStr: sub.minutoStr, sub });
      subMap.set(sub.entraId, { type: 'entra', minuteStr: sub.minutoStr, sub });
    });

    return { currentOnFieldIds: onField, playerSubMap: subMap };
  }, [playerStats, substitutions]);

  // Filtered list of player stats
  const filteredPlayerStats = useMemo(() => {
    const list = playerStats.filter(p => {
      // 1. Roster filter
      if ((rosterFilter === 'campo' || rosterFilter === 'titulares') && !currentOnFieldIds.has(p.playerId)) return false;
      if (rosterFilter === 'banquillo' && currentOnFieldIds.has(p.playerId)) return false;
      if (rosterFilter === 'convocadas' && !p.isConvocada) return false;
      if (rosterFilter === 'con_eventos') {
        const hasEvents = (p.goles_metidos || 0) > 0 ||
          (p.asistencias || 0) > 0 ||
          (p.recuperaciones_balon || 0) > 0 ||
          (p.perdidas_balon || 0) > 0 ||
          (p.goles_encajados || 0) > 0 ||
          (p.tarjetas_amarillas || 0) > 0 ||
          (p.tarjetas_rojas || 0) > 0 ||
          (p.minutos || 0) > 0;
        if (!hasEvents) return false;
      }

      // 2. Search query
      if (!playerSearch.trim()) return true;
      const q = playerSearch.toLowerCase().trim();
      return (
        p.nombre.toLowerCase().includes(q) || 
        p.apellidos.toLowerCase().includes(q) || 
        (p.dorsal && p.dorsal.toString().includes(q)) ||
        (p.posicion && p.posicion.toLowerCase().includes(q))
      );
    });

    if (rosterFilter === 'titulares' || rosterFilter === 'campo') {
      return [...list].sort((a, b) => {
        const orderA = getTacticalSortOrder(a.posicionActiva || a.posicion);
        const orderB = getTacticalSortOrder(b.posicionActiva || b.posicion);
        if (orderA !== orderB) return orderA - orderB;
        return (parseInt(a.dorsal) || 99) - (parseInt(b.dorsal) || 99);
      });
    }

    return list;
  }, [playerStats, rosterFilter, playerSearch, currentOnFieldIds]);

  // Active selected player
  const selectedPlayer = playerStats.find(p => p.playerId === selectedPlayerId) || filteredPlayerStats[0] || playerStats[0];

  const onFieldCount = currentOnFieldIds.size;
  const benchCount = useMemo(() => playerStats.filter(p => !currentOnFieldIds.has(p.playerId) && (p.isConvocada || p.suplente || (p.minutos ?? 0) > 0)).length, [playerStats, currentOnFieldIds]);
  const titularesCount = useMemo(() => playerStats.filter(p => p.titular).length, [playerStats]);
  const convocadasCount = useMemo(() => playerStats.filter(p => p.isConvocada).length, [playerStats]);
  const activeCount = useMemo(() => playerStats.filter(p => 
    (p.goles_metidos || 0) > 0 ||
    (p.asistencias || 0) > 0 ||
    (p.recuperaciones_balon || 0) > 0 ||
    (p.perdidas_balon || 0) > 0 ||
    (p.tarjetas_amarillas || 0) > 0 ||
    (p.tarjetas_rojas || 0) > 0 ||
    (p.minutos || 0) > 0
  ).length, [playerStats]);

  return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center p-0.5 sm:p-1 md:p-1.5 bg-black/85 backdrop-blur-md animate-in fade-in duration-200">
      <div className="bg-slate-900 border border-slate-800 rounded-xl md:rounded-2xl w-full max-w-[99vw] 2xl:max-w-[1440px] h-[99vh] md:h-[98vh] max-h-[1020px] flex flex-col shadow-2xl overflow-hidden text-left">
        
        {/* HEADER BAR - Responsive on iPad */}
        <div className="bg-slate-950/95 border-b border-slate-800 px-2.5 sm:px-3 py-1 sm:py-1.5 flex flex-wrap items-center justify-between gap-1.5 shrink-0">
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400 shrink-0">
              <Zap className="w-4 h-4 fill-current" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[9px] font-black uppercase tracking-widest text-cyan-400 bg-cyan-950/80 px-1.5 py-0.5 rounded border border-cyan-800">
                  Estadísticas en Vivo
                </span>
                <span className="text-[9px] font-bold uppercase tracking-wider text-amber-300 bg-amber-950/60 px-1.5 py-0.5 rounded border border-amber-600/40" title={`Categoría ${durationConfig.categoryName}: ${durationConfig.partsLabel}`}>
                  {durationConfig.categoryName}: {durationConfig.totalMinutes}' ({durationConfig.partsLabel})
                </span>
                <span className="text-[10px] text-slate-400 font-semibold">
                  {match.fecha === 'Pendiente' ? 'Fecha pendiente' : match.fecha} • {match.hora ? `${match.hora} h` : 'Hora por definir'}
                </span>
              </div>
              {(() => {
                const statsMeta = (match.estadisticas as any)?.rffm_meta;
                const isRffmMatch = statsMeta?.source === 'rffm_calendar';
                const ourCrestUrl = isRffmMatch
                  ? String(match.tipo === 'Local' ? statsMeta?.escudoLocal || '' : statsMeta?.escudoVisitante || '').trim()
                  : '';
                const rivalCrestUrl = isRffmMatch
                  ? String(match.tipo === 'Local' ? statsMeta?.escudoVisitante || '' : statsMeta?.escudoLocal || '').trim()
                  : '';
                const renderOurCrest = () => (
                  <div className="w-5 h-5 bg-white p-0.5 rounded-lg shrink-0 shadow-xs border border-slate-700 flex items-center justify-center overflow-hidden">
                    {ourCrestUrl ? (
                      <img
                        src={ourCrestUrl}
                        alt={teamName}
                        className="w-full h-full object-contain"
                        crossOrigin="anonymous"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <UDLaPovedaLogo className="w-full h-full" />
                    )}
                  </div>
                );

                return (
              <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap mt-0.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  {match.tipo === 'Local' ? (
                    renderOurCrest()
                  ) : (
                    <RivalBadge rivalName={match.rival} fallbackCrestUrl={rivalCrestUrl} size="xs" className="w-5 h-5" />
                  )}
                  <span className="text-xs sm:text-sm md:text-base font-black text-white uppercase tracking-tight truncate max-w-[120px] sm:max-w-[180px]">
                    {match.tipo === 'Local' ? teamName : match.rival}
                  </span>
                </div>

                {/* Marcador interactivo en cabecera con ajuste directo */}
                <div className="flex items-center gap-0.5 bg-slate-950/90 border border-slate-800 px-1 py-0.5 rounded-lg shadow-inner">
                  <button
                    type="button"
                    onClick={() => adjustTeamTotal(match.tipo === 'Local' ? 'goles_favor' : 'goles_contra', -1)}
                    className="w-5 h-5 rounded hover:bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center font-black text-xs cursor-pointer transition-colors"
                    title={`Restar gol a ${match.tipo === 'Local' ? teamName : match.rival}`}
                  >
                    -
                  </button>
                  <span className={`font-mono font-black text-xs sm:text-sm px-1 min-w-[16px] text-center ${match.tipo === 'Local' ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {match.tipo === 'Local' ? teamTotals.goles_favor : teamTotals.goles_contra}
                  </span>
                  <button
                    type="button"
                    onClick={() => adjustTeamTotal(match.tipo === 'Local' ? 'goles_favor' : 'goles_contra', 1)}
                    className="w-5 h-5 rounded hover:bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center font-black text-xs cursor-pointer transition-colors"
                    title={`Sumar gol a ${match.tipo === 'Local' ? teamName : match.rival}`}
                  >
                    +
                  </button>
                  <span className="text-slate-600 font-black text-xs px-0.5">-</span>
                  <button
                    type="button"
                    onClick={() => adjustTeamTotal(match.tipo === 'Local' ? 'goles_contra' : 'goles_favor', -1)}
                    className="w-5 h-5 rounded hover:bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center font-black text-xs cursor-pointer transition-colors"
                    title={`Restar gol a ${match.tipo === 'Local' ? match.rival : teamName}`}
                  >
                    -
                  </button>
                  <span className={`font-mono font-black text-xs sm:text-sm px-1 min-w-[16px] text-center ${match.tipo === 'Local' ? 'text-rose-400' : 'text-emerald-400'}`}>
                    {match.tipo === 'Local' ? teamTotals.goles_contra : teamTotals.goles_favor}
                  </span>
                  <button
                    type="button"
                    onClick={() => adjustTeamTotal(match.tipo === 'Local' ? 'goles_contra' : 'goles_favor', 1)}
                    className="w-5 h-5 rounded hover:bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center font-black text-xs cursor-pointer transition-colors"
                    title={`Sumar gol a ${match.tipo === 'Local' ? match.rival : teamName}`}
                  >
                    +
                  </button>
                </div>

                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-xs sm:text-sm md:text-base font-black text-white uppercase tracking-tight truncate max-w-[120px] sm:max-w-[180px]">
                    {match.tipo === 'Local' ? match.rival : teamName}
                  </span>
                  {match.tipo === 'Local' ? (
                    <RivalBadge rivalName={match.rival} fallbackCrestUrl={rivalCrestUrl} size="xs" className="w-5 h-5" />
                  ) : (
                    renderOurCrest()
                  )}
                </div>

                {(teamTotals.goles_favor > 0 || teamTotals.goles_contra > 0) && (
                  <button
                    type="button"
                    onClick={handleResetAllGoals}
                    className="text-[10px] font-bold text-rose-400 hover:text-white bg-rose-950/60 hover:bg-rose-900 border border-rose-800/80 px-2 py-0.5 rounded cursor-pointer transition-all flex items-center gap-1 shadow-xs ml-0.5"
                    title="Borrar goles y restablecer marcador a 0 - 0"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>0 - 0</span>
                  </button>
                )}
              </div>
                );
              })()}
            </div>
          </div>

          {/* TAB BUTTONS & VISUALIZAR CAMPO */}
          <div className="flex items-center gap-1.5 flex-wrap">
            {/* BADGE AVISO 11 TITULARES */}
            <div className="hidden xl:flex items-center">
              {titularesCount === 11 ? (
                <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-emerald-950/80 border border-emerald-500/50 text-emerald-300 text-[11px] font-bold shadow-sm" title="Once inicial completo">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>11 Titulares (Completo)</span>
                </span>
              ) : titularesCount > 11 ? (
                <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-amber-950/80 border border-amber-500/50 text-amber-300 text-[11px] font-bold shadow-sm" title="Superado el máximo de 11 titulares">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>Aviso: {titularesCount}/11 Titulares</span>
                </span>
              ) : (
                <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 text-[11px] font-medium" title={`Faltan ${11 - titularesCount} para completar el once`}>
                  <Users className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                  <span>Titulares: <strong className="text-blue-300">{titularesCount}/11</strong></span>
                </span>
              )}
            </div>

            {/* BOTÓN PROMINENTE VISUALIZAR CAMPO */}
            <button
              type="button"
              onClick={() => setActiveTab('campo')}
              className={`px-3 py-1.5 rounded-xl text-xs font-black uppercase tracking-wider transition-all flex items-center gap-1.5 cursor-pointer shadow-md ${
                activeTab === 'campo'
                  ? 'bg-gradient-to-r from-emerald-400 to-teal-400 text-slate-950 ring-2 ring-emerald-300 font-black shadow-emerald-950/60'
                  : 'bg-emerald-950/90 hover:bg-emerald-900/90 text-emerald-300 border border-emerald-500/50 hover:border-emerald-400'
              }`}
              title="Visualizar colocación de jugadoras en el campo y gestionar sustituciones"
            >
              <Compass className="w-3.5 h-3.5 text-emerald-400" />
              <span>VISUALIZAR CAMPO</span>
              {substitutions.length > 0 && (
                <span className="text-[10px] font-mono px-1.5 py-0.2 bg-emerald-900/90 border border-emerald-400 text-emerald-200 rounded-full font-bold">
                  {substitutions.length}
                </span>
              )}
            </button>

            <div className="flex items-center gap-1 bg-slate-900 p-0.5 rounded-xl border border-slate-800">
              <button
                onClick={() => setActiveTab('rapido')}
                className={`px-2 sm:px-2.5 py-1 rounded-lg text-[11px] sm:text-xs font-black uppercase transition-all flex items-center gap-1 cursor-pointer ${
                  activeTab === 'rapido'
                    ? 'bg-cyan-500 text-black shadow-sm'
                    : 'text-slate-400 hover:text-white hover:bg-slate-850'
                }`}
              >
                <Zap className="w-3 h-3" />
                <span>Registro Rápido</span>
              </button>

              <button
                onClick={() => setActiveTab('matriz')}
                className={`px-2 sm:px-2.5 py-1 rounded-lg text-[11px] sm:text-xs font-black uppercase transition-all flex items-center gap-1 cursor-pointer ${
                  activeTab === 'matriz'
                    ? 'bg-cyan-500 text-black shadow-sm'
                    : 'text-slate-400 hover:text-white hover:bg-slate-850'
                }`}
              >
                <ListOrdered className="w-3 h-3" />
                <span className="hidden sm:inline">Matriz Jugadoras</span>
                <span className="sm:hidden">Matriz</span>
              </button>

              <button
                onClick={() => setActiveTab('resumen')}
                className={`px-2 sm:px-2.5 py-1 rounded-lg text-[11px] sm:text-xs font-black uppercase transition-all flex items-center gap-1 cursor-pointer ${
                  activeTab === 'resumen'
                    ? 'bg-cyan-500 text-black shadow-sm'
                    : 'text-slate-400 hover:text-white hover:bg-slate-850'
                }`}
              >
                <BarChart2 className="w-3 h-3" />
                <span>Totales</span>
              </button>
            </div>
          </div>

          <button
            onClick={onClose}
            className="w-8 h-8 rounded-xl bg-slate-850 hover:bg-slate-800 border border-slate-750 flex items-center justify-center text-slate-400 hover:text-white transition-all cursor-pointer shrink-0"
            title="Cerrar modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* CRONÓMETRO DE PARTIDO PROFESIONAL (ESTADIO / BROADCAST TV) */}
        <div className="bg-gradient-to-r from-slate-950 via-[#070F1E] to-slate-950 border-b border-cyan-500/30 px-2.5 sm:px-3 py-1 sm:py-1.5 flex flex-wrap items-center justify-between gap-2 shrink-0 shadow-inner">
          
          {/* DISPLAY DIGITAL Y MINUTO OFICIAL */}
          <div className="flex items-center gap-2 sm:gap-2.5 flex-wrap">
            <div className="bg-black/90 border border-cyan-500/40 rounded-xl px-2.5 py-1 flex items-center gap-2.5 shadow-lg">
              <div className="flex flex-col">
                <span className="text-[9px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1">
                  <Clock className={`w-3 h-3 ${isChronoRunning ? 'text-emerald-400 animate-pulse' : 'text-slate-500'}`} />
                  <span>Crono</span>
                </span>
                
                {/* DÍGITOS DIGITALES */}
                <div className="flex items-baseline gap-1 font-mono">
                  <span className={`text-xl sm:text-2xl font-black tracking-wider leading-none ${
                    isChronoRunning ? 'text-cyan-300 drop-shadow-[0_0_8px_rgba(6,182,212,0.6)]' : 'text-slate-200'
                  }`}>
                    {chronoDisplay.mainTime}
                  </span>
                  
                  {/* INSIGNIA DE DESCUENTO ILUMINADA */}
                  {chronoDisplay.isExtraTime && chronoDisplay.extraTime && (
                    <span className="text-amber-400 font-black text-xs font-mono animate-pulse bg-amber-950/80 border border-amber-500/60 px-1 py-0.2 rounded shadow-xs">
                      {chronoDisplay.extraTime}
                    </span>
                  )}
                </div>
              </div>

              {/* MINUTO OFICIAL REGISTRADO (Ej: 45+2', 90+3') */}
              <div className="flex flex-col border-l border-slate-800 pl-2 justify-center">
                <div className="flex items-center gap-1">
                  <span className="text-[9px] text-slate-400 font-bold uppercase">Min:</span>
                  <span className="text-xs font-black font-mono text-cyan-300 bg-slate-900 border border-cyan-500/40 px-1.5 py-0.2 rounded shadow-xs">
                    {chronoDisplay.matchMinuteStr}
                  </span>
                </div>
                <div className="flex items-center gap-1 mt-0.5">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${
                    isChronoRunning 
                      ? 'bg-emerald-400 animate-ping' 
                      : chronoPhase === 'finalizado' 
                      ? 'bg-rose-500' 
                      : chronoPhase === 'descanso' 
                      ? 'bg-amber-400' 
                      : 'bg-slate-600'
                  }`} />
                  <span className={`text-[9px] font-extrabold uppercase tracking-wider ${
                    isChronoRunning 
                      ? 'text-emerald-400 font-black' 
                      : chronoPhase === 'finalizado' 
                      ? 'text-rose-400 font-black' 
                      : chronoPhase === 'descanso' 
                      ? 'text-amber-300 font-black' 
                      : 'text-slate-400'
                  }`}>
                    {chronoDisplay.phaseLabel}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* BOTONERA DE CONTROL DE PARTIDO */}
          <div className="flex items-center gap-1 sm:gap-1.5 flex-wrap">
            
            {/* 1. INICIO DE PARTIDO / 1ª PARTE (0' a 45' + descuento) */}
            <Button
              type="button"
              onClick={handleStartFirstHalf}
              size="sm"
              className={`h-7 sm:h-7.5 px-2 sm:px-2.5 text-[11px] font-black cursor-pointer rounded-xl transition-all shadow-sm flex items-center gap-1 ${
                chronoPhase === '1t' && isChronoRunning
                  ? 'bg-emerald-500 text-black font-black ring-2 ring-emerald-400/50 shadow-emerald-950/50'
                  : 'bg-emerald-600 hover:bg-emerald-500 text-white'
              }`}
              title="Iniciar partido y 1ª parte desde el minuto 00:00"
            >
              <Play className="w-3 h-3 fill-current shrink-0" />
              <span>Inicio 1T</span>
            </Button>

            {/* 2. FIN 1ª PARTE / DESCANSO */}
            <Button
              type="button"
              onClick={handleEndFirstHalf}
              size="sm"
              className={`h-7 sm:h-7.5 px-2 sm:px-2.5 text-[11px] font-black cursor-pointer rounded-xl transition-all shadow-sm flex items-center gap-1 ${
                chronoPhase === 'descanso'
                  ? 'bg-amber-500 text-black font-black ring-2 ring-amber-400/50 shadow-amber-950/50'
                  : 'bg-amber-600 hover:bg-amber-500 text-white'
              }`}
              title="Parar al final de la 1ª parte (Descanso)"
            >
              <Pause className="w-3 h-3 shrink-0" />
              <span>Fin 1T</span>
            </Button>

            {/* 3. INICIO 2ª PARTE (Empieza en minuto 45) */}
            <Button
              type="button"
              onClick={handleStartSecondHalf}
              size="sm"
              className={`h-7 sm:h-7.5 px-2 sm:px-2.5 text-[11px] font-black cursor-pointer rounded-xl transition-all shadow-sm flex items-center gap-1 ${
                chronoPhase === '2t' && isChronoRunning
                  ? 'bg-blue-500 text-white font-black ring-2 ring-blue-400/50 shadow-blue-950/50'
                  : 'bg-blue-600 hover:bg-blue-500 text-white'
              }`}
              title="Iniciar segunda parte desde el minuto 45"
            >
              <Play className="w-3 h-3 fill-current shrink-0" />
              <span>Inicio 2T (45')</span>
            </Button>

            {/* 4. FINAL DEL PARTIDO */}
            <Button
              type="button"
              onClick={handleEndMatch}
              size="sm"
              className={`h-7 sm:h-7.5 px-2 sm:px-2.5 text-[11px] font-black cursor-pointer rounded-xl transition-all shadow-sm flex items-center gap-1 ${
                chronoPhase === 'finalizado'
                  ? 'bg-rose-500 text-white font-black ring-2 ring-rose-400/50 shadow-rose-950/50'
                  : 'bg-rose-600 hover:bg-rose-500 text-white'
              }`}
              title="Finalizar el partido (Fin 2ª parte)"
            >
              <Square className="w-3 h-3 fill-current shrink-0" />
              <span>Fin Partido</span>
            </Button>

            {/* PAUSA TEMPORAL / REANUDAR */}
            {(chronoPhase === '1t' || chronoPhase === '2t') && (
              <button
                type="button"
                onClick={handleTogglePause}
                className={`h-7 sm:h-7.5 px-2 rounded-xl border text-[11px] font-black cursor-pointer transition-all flex items-center gap-1 shadow-sm ${
                  isChronoRunning
                    ? 'bg-slate-900 hover:bg-slate-800 text-amber-300 border-amber-500/40'
                    : 'bg-emerald-950 hover:bg-emerald-900 text-emerald-300 border-emerald-500/50 ring-1 ring-emerald-500/40'
                }`}
                title={isChronoRunning ? 'Pausar el tiempo por interrupción o lesión' : 'Reanudar el tiempo de juego'}
              >
                {isChronoRunning ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3 fill-current" />}
                <span className="hidden sm:inline">{isChronoRunning ? 'Pausar' : 'Reanudar'}</span>
              </button>
            )}

            {/* BOTÓN DE REINICIO DE CRONO CONTEXTUAL (1T -> Minuto 0 / 2T -> Minuto 45) */}
            <Button
              type="button"
              onClick={handleRequestReset}
              size="sm"
              variant="outline"
              className={`h-7 sm:h-7.5 px-2 text-[11px] font-black cursor-pointer rounded-xl transition-all shadow-sm flex items-center gap-1 ${
                (isSecondHalf && (chronoSeconds !== 45 * 60 || isChronoRunning)) ||
                (!isSecondHalf && (chronoSeconds > 0 || isChronoRunning || chronoPhase !== 'pre'))
                  ? 'border-rose-500/50 hover:border-rose-400 bg-rose-950/40 hover:bg-rose-900/60 text-rose-300 ring-1 ring-rose-500/30'
                  : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
              }`}
              title={
                isSecondHalf
                  ? "Reiniciar 2ª parte al minuto 45:00 si se inició por error"
                  : "Reiniciar 1ª parte al minuto 00:00 si se inició por error"
              }
            >
              <RotateCcw className="w-3 h-3 text-rose-400 shrink-0" />
              <span>{isSecondHalf ? "Reset 2T" : "Reset 1T"}</span>
            </Button>

            {/* BOTÓN REINICIAR PARTIDO COMPLETO A CERO (VOLVER A EMPEZAR) */}
            <Button
              type="button"
              onClick={() => setShowFullResetConfirm(true)}
              size="sm"
              className="h-7 sm:h-7.5 px-2.5 text-[11px] font-black cursor-pointer rounded-xl transition-all shadow-sm flex items-center gap-1.5 bg-rose-600 hover:bg-rose-500 text-white border border-rose-400/40 hover:shadow-rose-950/40"
              title="Restablecer todo el partido a cero (cronómetro 00:00, marcador 0 - 0, eventos, estadísticas y cambios a 0) para volver a empezar"
            >
              <RotateCcw className="w-3.5 h-3.5 text-white shrink-0" />
              <span>Reiniciar Partido a 0</span>
            </Button>

            {/* AJUSTE FINO MANUAL (+1m / -1m / Reset) */}
            <div className="flex items-center gap-0.5 bg-slate-900 p-0.5 rounded-xl border border-slate-800 shadow-inner">
              <button
                type="button"
                onClick={() => handleAdjustMinutes(-1)}
                className="h-6 px-1 text-[10px] font-bold text-slate-400 hover:text-white rounded hover:bg-slate-800 cursor-pointer transition-colors"
                title="Restar 1 minuto"
              >
                -1'
              </button>
              <button
                type="button"
                onClick={() => handleAdjustMinutes(1)}
                className="h-6 px-1 text-[10px] font-bold text-slate-400 hover:text-white rounded hover:bg-slate-800 cursor-pointer transition-colors"
                title="Sumar 1 minuto"
              >
                +1'
              </button>
            </div>

          </div>

        </div>

        {/* TEAM COLLECTIVE ACTIONS & LIVE STATUS BAR - Ultra-compact space-saver for iPad to fit 11 starters without scroll */}
        {activeTab !== 'campo' && (
        <div className="bg-slate-950/90 border-b border-slate-800 px-2.5 sm:px-3 py-1 shrink-0">
          
          {!showExpandedCollective ? (
            /* SLIM 1-LINE DOCK: Córners, Faltas, Balones y Tarjetas en una sola línea ultra-compacta */
            <div className="flex items-center justify-between gap-1.5 sm:gap-2 flex-wrap text-[10px] sm:text-[11px]">
              <div className="flex items-center gap-1.5 sm:gap-2.5 flex-wrap">
                
                {/* Córners Fav / Cont */}
                <div className="flex items-center gap-1 bg-sky-950/30 border border-sky-500/40 rounded-lg px-2 py-0.5">
                  <Flag className="w-3 h-3 text-sky-400 shrink-0" />
                  <span className="font-extrabold text-sky-200">Córners:</span>
                  <div className="flex items-center gap-0.5 bg-slate-900 px-1 py-0.2 rounded border border-slate-800">
                    <span className="text-[9px] text-slate-400 font-bold">Fav:</span>
                    <button
                      type="button"
                      onClick={() => adjustTeamTotal('corners_favor', -1)}
                      className="w-4 h-4 rounded hover:bg-slate-800 text-slate-300 font-bold flex items-center justify-center text-[10px] cursor-pointer"
                    >
                      -
                    </button>
                    <strong className="text-sky-300 font-mono font-black px-0.5 min-w-[12px] text-center">
                      {teamTotals.corners_favor}
                    </strong>
                    <button
                      type="button"
                      onClick={() => adjustTeamTotal('corners_favor', 1)}
                      className="w-4 h-4 rounded bg-sky-600 hover:bg-sky-500 text-white font-black flex items-center justify-center text-[10px] cursor-pointer"
                    >
                      +
                    </button>
                  </div>

                  <span className="text-slate-600">|</span>

                  <div className="flex items-center gap-0.5 bg-slate-900 px-1 py-0.2 rounded border border-slate-800">
                    <span className="text-[9px] text-slate-400 font-bold">Cont:</span>
                    <button
                      type="button"
                      onClick={() => adjustTeamTotal('corners_contra', -1)}
                      className="w-4 h-4 rounded hover:bg-slate-800 text-slate-300 font-bold flex items-center justify-center text-[10px] cursor-pointer"
                    >
                      -
                    </button>
                    <strong className="text-rose-400 font-mono font-black px-0.5 min-w-[12px] text-center">
                      {teamTotals.corners_contra}
                    </strong>
                    <button
                      type="button"
                      onClick={() => adjustTeamTotal('corners_contra', 1)}
                      className="w-4 h-4 rounded bg-rose-600 hover:bg-rose-500 text-white font-black flex items-center justify-center text-[10px] cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>

                {/* Faltas Fav / Cont */}
                <div className="flex items-center gap-1 bg-purple-950/30 border border-purple-500/40 rounded-lg px-2 py-0.5">
                  <Shield className="w-3 h-3 text-purple-300 shrink-0" />
                  <span className="font-extrabold text-purple-200">Faltas:</span>
                  <div className="flex items-center gap-0.5 bg-slate-900 px-1 py-0.2 rounded border border-slate-800">
                    <span className="text-[9px] text-slate-400 font-bold">Fav:</span>
                    <button
                      type="button"
                      onClick={() => adjustTeamTotal('faltas_favor', -1)}
                      className="w-4 h-4 rounded hover:bg-slate-800 text-slate-300 font-bold flex items-center justify-center text-[10px] cursor-pointer"
                    >
                      -
                    </button>
                    <strong className="text-purple-300 font-mono font-black px-0.5 min-w-[12px] text-center">
                      {teamTotals.faltas_favor}
                    </strong>
                    <button
                      type="button"
                      onClick={() => adjustTeamTotal('faltas_favor', 1)}
                      className="w-4 h-4 rounded bg-purple-600 hover:bg-purple-500 text-white font-black flex items-center justify-center text-[10px] cursor-pointer"
                    >
                      +
                    </button>
                  </div>

                  <span className="text-slate-600">|</span>

                  <div className="flex items-center gap-0.5 bg-slate-900 px-1 py-0.2 rounded border border-slate-800">
                    <span className="text-[9px] text-slate-400 font-bold">Cont:</span>
                    <button
                      type="button"
                      onClick={() => adjustTeamTotal('faltas_contra', -1)}
                      className="w-4 h-4 rounded hover:bg-slate-800 text-slate-300 font-bold flex items-center justify-center text-[10px] cursor-pointer"
                    >
                      -
                    </button>
                    <strong className="text-amber-300 font-mono font-black px-0.5 min-w-[12px] text-center">
                      {teamTotals.faltas_contra}
                    </strong>
                    <button
                      type="button"
                      onClick={() => adjustTeamTotal('faltas_contra', 1)}
                      className="w-4 h-4 rounded bg-amber-500 hover:bg-amber-400 text-black font-black flex items-center justify-center text-[10px] cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>

                {/* Balones e incidentes rápidos */}
                <div className="hidden lg:flex items-center gap-2 text-[10px] text-slate-300">
                  <span className="bg-slate-900 px-2 py-0.5 rounded border border-slate-800 flex items-center gap-1">
                    <Zap className="w-2.5 h-2.5 text-cyan-400" />
                    <span>Recup: <strong className="text-cyan-300 font-mono">{teamTotals.recuperaciones_balon}</strong></span>
                    <span className="text-slate-600">|</span>
                    <span>Pérd: <strong className="text-amber-400 font-mono">{teamTotals.perdidas_balon}</strong></span>
                  </span>

                  <span className="bg-slate-900 px-2 py-0.5 rounded border border-slate-800 flex items-center gap-1">
                    <span>🟨 <strong className="text-yellow-400 font-mono">{teamTotals.tarjetas_amarillas}</strong></span>
                    <span className="text-slate-600">|</span>
                    <span>🟥 <strong className="text-rose-500 font-mono">{teamTotals.tarjetas_rojas}</strong></span>
                  </span>
                </div>

              </div>

              {/* Toggle to expand/collapse large counters */}
              <button
                type="button"
                onClick={() => setShowExpandedCollective(true)}
                className="text-[9px] font-black uppercase tracking-wider text-cyan-400 hover:text-white bg-slate-900 hover:bg-slate-800 px-2 py-0.5 rounded-md border border-slate-800 flex items-center gap-1 cursor-pointer transition-colors"
                title="Expandir vista completa de acciones colectivas"
              >
                <span>+ Colectivo</span>
                <ChevronDown className="w-3 h-3" />
              </button>
            </div>
          ) : (
            /* VISTA EXPANDIDA CON TODAS LAS TARJETAS GRANDES Y OPCIÓN DE CONTRAER */
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-black uppercase tracking-wider text-cyan-400 flex items-center gap-1">
                  <Layers className="w-3 h-3" />
                  <span>Acciones Colectivas del Equipo</span>
                </span>
                <button
                  type="button"
                  onClick={() => setShowExpandedCollective(false)}
                  className="text-[9px] font-black uppercase text-slate-400 hover:text-white bg-slate-900 hover:bg-slate-800 px-2 py-0.5 rounded border border-slate-800 flex items-center gap-1 cursor-pointer transition-colors"
                >
                  <span>Compactar</span>
                  <ChevronUp className="w-3 h-3" />
                </button>
              </div>

              {/* 4 Quick Collective Action Counters */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-1.5 sm:gap-2 w-full">
                {/* 1. Córner a Favor */}
                <div className="bg-sky-950/30 border border-sky-500/40 rounded-xl px-2.5 py-1 flex items-center justify-between gap-2 shadow-xs">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Flag className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                    <span className="text-[10px] sm:text-[11px] font-black text-sky-200 uppercase tracking-wide truncate">
                      Córner Fav
                    </span>
                    <span className="text-sm sm:text-base font-black text-sky-300 font-mono">
                      {teamTotals.corners_favor}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => adjustTeamTotal('corners_favor', -1)}
                      className="h-6 w-6 rounded-lg bg-slate-900 hover:bg-slate-800 active:scale-95 text-slate-300 border border-slate-750 flex items-center justify-center font-black text-xs cursor-pointer transition-all"
                      title="Restar córner favor"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => adjustTeamTotal('corners_favor', 1)}
                      className="h-6 px-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 active:scale-95 text-black font-black text-xs flex items-center justify-center gap-1 cursor-pointer transition-all shadow-sm"
                      title="Sumar córner favor"
                    >
                      <Plus className="w-3 h-3 stroke-[3]" />
                      <span>+1</span>
                    </button>
                  </div>
                </div>

                {/* 2. Córner en Contra */}
                <div className="bg-rose-950/30 border border-rose-500/40 rounded-xl px-2.5 py-1 flex items-center justify-between gap-2 shadow-xs">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Flag className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    <span className="text-[10px] sm:text-[11px] font-black text-rose-200 uppercase tracking-wide truncate">
                      Córner Cont
                    </span>
                    <span className="text-sm sm:text-base font-black text-rose-400 font-mono">
                      {teamTotals.corners_contra}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => adjustTeamTotal('corners_contra', -1)}
                      className="h-6 w-6 rounded-lg bg-slate-900 hover:bg-slate-800 active:scale-95 text-slate-300 border border-slate-750 flex items-center justify-center font-black text-xs cursor-pointer transition-all"
                      title="Restar córner contra"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => adjustTeamTotal('corners_contra', 1)}
                      className="h-6 px-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 active:scale-95 text-white font-black text-xs flex items-center justify-center gap-1 cursor-pointer transition-all shadow-sm"
                      title="Sumar córner contra"
                    >
                      <Plus className="w-3 h-3 stroke-[3]" />
                      <span>+1</span>
                    </button>
                  </div>
                </div>

                {/* 3. Falta a Favor */}
                <div className="bg-purple-950/30 border border-purple-500/40 rounded-xl px-2.5 py-1 flex items-center justify-between gap-2 shadow-xs">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Shield className="w-3.5 h-3.5 text-purple-300 shrink-0" />
                    <span className="text-[10px] sm:text-[11px] font-black text-purple-200 uppercase tracking-wide truncate">
                      Falta Fav
                    </span>
                    <span className="text-sm sm:text-base font-black text-purple-300 font-mono">
                      {teamTotals.faltas_favor}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => adjustTeamTotal('faltas_favor', -1)}
                      className="h-6 w-6 rounded-lg bg-slate-900 hover:bg-slate-800 active:scale-95 text-slate-300 border border-slate-750 flex items-center justify-center font-black text-xs cursor-pointer transition-all"
                      title="Restar falta favor"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => adjustTeamTotal('faltas_favor', 1)}
                      className="h-6 px-1.5 rounded-lg bg-purple-500 hover:bg-purple-400 active:scale-95 text-white font-black text-xs flex items-center justify-center gap-1 cursor-pointer transition-all shadow-sm"
                      title="Sumar falta favor"
                    >
                      <Plus className="w-3 h-3 stroke-[3]" />
                      <span>+1</span>
                    </button>
                  </div>
                </div>

                {/* 4. Falta en Contra */}
                <div className="bg-amber-950/30 border border-amber-500/40 rounded-xl px-2.5 py-1 flex items-center justify-between gap-2 shadow-xs">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span className="text-[10px] sm:text-[11px] font-black text-amber-200 uppercase tracking-wide truncate">
                      Falta Cont
                    </span>
                    <span className="text-sm sm:text-base font-black text-amber-300 font-mono">
                      {teamTotals.faltas_contra}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => adjustTeamTotal('faltas_contra', -1)}
                      className="h-6 w-6 rounded-lg bg-slate-900 hover:bg-slate-800 active:scale-95 text-slate-300 border border-slate-750 flex items-center justify-center font-black text-xs cursor-pointer transition-all"
                      title="Restar falta contra"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => adjustTeamTotal('faltas_contra', 1)}
                      className="h-6 px-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 active:scale-95 text-black font-black text-xs flex items-center justify-center gap-1 cursor-pointer transition-all shadow-sm"
                      title="Sumar falta contra"
                    >
                      <Plus className="w-3 h-3 stroke-[3]" />
                      <span>+1</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

        </div>
        )}

        {/* MODAL MAIN CONTENT */}
        <div className="flex-1 min-h-0 overflow-hidden p-1.5 sm:p-2 flex flex-col">
          
          {/* TAB 1: REGISTRO RÁPIDO EN DIRECTO (ADAPTADO AL IPAD) */}
          {activeTab === 'rapido' && (
            <div className="flex flex-col md:flex-row gap-2.5 sm:gap-3 h-full min-h-0 overflow-hidden">
              
              {/* LEFT PANEL: COMPLETE ROSTER SELECTOR (UNIFIED, NO 18-PLAYER CUTOFF, NO-SCROLL FOR 11 TITULARES) */}
              <div className="w-full md:w-84 lg:w-92 xl:w-[420px] shrink-0 flex flex-col h-full min-h-0 bg-slate-950/80 p-1.5 sm:p-2 rounded-2xl border border-slate-800/90 shadow-xl overflow-hidden">
                
                {/* Header with Title, Mode Switcher & Counter */}
                <div className="flex items-center justify-between pb-1 border-b border-slate-800 shrink-0">
                  <div className="flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-cyan-400" />
                    <span className="text-[11px] font-black uppercase text-white tracking-wider">
                      {(rosterFilter === 'campo' || rosterFilter === 'titulares')
                        ? (substitutions.length > 0 ? 'Once en Campo' : 'Once Inicial')
                        : rosterFilter === 'banquillo'
                        ? 'Banquillo / Suplentes'
                        : rosterFilter === 'convocadas'
                        ? 'Convocadas'
                        : rosterFilter === 'con_eventos'
                        ? 'Jugadoras Activas'
                        : 'Plantilla'}
                    </span>
                    {(rosterFilter === 'campo' || rosterFilter === 'titulares') && onFieldCount === 11 && (
                      <span className="text-[9px] bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 px-1 py-0.2 rounded font-black flex items-center gap-0.5">
                        <CheckCircle2 className="w-2.5 h-2.5" />
                        <span>11</span>
                      </span>
                    )}
                  </div>

                  {/* Mode switcher: 1 Col (Auto-ajustada sin scroll) / 2 Cols (Cuadrícula 6+5) */}
                  <div className="flex items-center gap-1">
                    <div className="flex items-center bg-slate-900 border border-slate-800 rounded-lg p-0.5">
                      <button
                        type="button"
                        onClick={() => setRosterViewMode('compact_1col')}
                        className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase transition-all flex items-center gap-1 cursor-pointer ${
                          rosterViewMode === 'compact_1col'
                            ? 'bg-cyan-500 text-black shadow-xs font-black'
                            : 'text-slate-400 hover:text-white'
                        }`}
                        title="Ver en 1 columna vertical ajustada sin scroll"
                      >
                        <List className="w-2.5 h-2.5" />
                        <span>1 Col</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setRosterViewMode('grid_2col')}
                        className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase transition-all flex items-center gap-1 cursor-pointer ${
                          rosterViewMode === 'grid_2col'
                            ? 'bg-cyan-500 text-black shadow-xs font-black'
                            : 'text-slate-400 hover:text-white'
                        }`}
                        title="Ver en 2 columnas tácticas (6 + 5) sin scroll"
                      >
                        <LayoutGrid className="w-2.5 h-2.5" />
                        <span>2 Cols</span>
                      </button>
                    </div>

                    <span className="text-[9px] font-bold text-cyan-300 bg-cyan-950/80 px-1.5 py-0.5 rounded border border-cyan-800 font-mono">
                      {filteredPlayerStats.length}
                    </span>
                  </div>
                </div>

                {/* Filter Pills: Campo (11 en juego) / Banquillo / Convocadas / Activas / Todas */}
                <div className="pt-1 pb-1 shrink-0 grid grid-cols-5 gap-1">
                  <button
                    type="button"
                    onClick={() => setRosterFilter('campo')}
                    className={`py-1 px-0.5 rounded-lg text-[9px] font-black uppercase tracking-tight transition-all cursor-pointer text-center truncate flex items-center justify-center gap-0.5 ${
                      rosterFilter === 'campo' || rosterFilter === 'titulares'
                        ? 'bg-gradient-to-r from-blue-600 to-cyan-600 text-white shadow-sm ring-1 ring-cyan-400/50'
                        : 'bg-blue-950/40 text-blue-300 hover:text-white border border-blue-900/60'
                    }`}
                    title="Ver las 11 jugadoras actualmente sobre el terreno de juego (refleja cambios del campo)"
                  >
                    <Star className={`w-2.5 h-2.5 ${onFieldCount === 11 ? 'fill-amber-400 text-amber-400' : 'text-cyan-300'}`} />
                    <span className="truncate">Campo ({onFieldCount}/11)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRosterFilter('banquillo')}
                    className={`py-1 px-0.5 rounded-lg text-[9px] font-black uppercase tracking-tight transition-all cursor-pointer text-center truncate flex items-center justify-center gap-0.5 ${
                      rosterFilter === 'banquillo'
                        ? 'bg-amber-600 text-white shadow-sm ring-1 ring-amber-400/50'
                        : 'bg-amber-950/30 text-amber-300 hover:text-white border border-amber-900/50'
                    }`}
                    title="Ver jugadoras en banquillo y sustituidas"
                  >
                    <span className="truncate">Banq. ({benchCount})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRosterFilter('convocadas')}
                    className={`py-1 px-0.5 rounded-lg text-[9px] font-black uppercase tracking-tight transition-all cursor-pointer text-center truncate ${
                      rosterFilter === 'convocadas'
                        ? 'bg-cyan-500 text-black shadow-sm'
                        : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
                    }`}
                  >
                    Conv. ({convocadasCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setRosterFilter('con_eventos')}
                    className={`py-1 px-0.5 rounded-lg text-[9px] font-black uppercase tracking-tight transition-all cursor-pointer text-center truncate ${
                      rosterFilter === 'con_eventos'
                        ? 'bg-cyan-500 text-black shadow-sm'
                        : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
                    }`}
                    title="Jugadoras con minutos o eventos registrados"
                  >
                    Activas ({activeCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setRosterFilter('todas')}
                    className={`py-1 px-0.5 rounded-lg text-[9px] font-black uppercase tracking-tight transition-all cursor-pointer text-center truncate ${
                      rosterFilter === 'todas'
                        ? 'bg-cyan-500 text-black shadow-sm'
                        : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
                    }`}
                  >
                    Todas ({playerStats.length})
                  </button>
                </div>

                {/* Sub-bar: Solo visible si no es campo, o si faltan jugadoras por asignar al campo */}
                {(rosterFilter === 'campo' || rosterFilter === 'titulares') ? (
                  onFieldCount < 11 && (
                    <div className="pb-1 shrink-0 flex items-center justify-between gap-1 px-2 py-0.5 bg-amber-950/40 border border-amber-500/40 rounded-lg">
                      <span className="text-amber-300 font-bold text-[10px]">Faltan {11 - onFieldCount} jugadoras en campo</span>
                      <button
                        type="button"
                        onClick={handleAutoAssignTitulares}
                        className="h-5 px-2 rounded bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 font-black text-[9px] uppercase tracking-wider flex items-center gap-1 cursor-pointer transition-all"
                        title="Asignar automáticamente 11 jugadoras"
                      >
                        <Zap className="w-2.5 h-2.5 fill-current" />
                        <span>Auto 11</span>
                      </button>
                    </div>
                  )
                ) : (
                  <div className="pb-1 shrink-0 flex items-center gap-1.5">
                    <div className="relative flex-1 min-w-0">
                      <Search className="w-3 h-3 text-slate-500 absolute left-2 top-1.5" />
                      <input
                        type="text"
                        value={playerSearch}
                        onChange={(e) => setPlayerSearch(e.target.value)}
                        placeholder="Buscar dorsal/nombre..."
                        className="w-full pl-6 pr-2 py-0.5 h-6.5 bg-slate-900/90 border border-slate-800 rounded-lg text-[11px] text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
                      />
                      {playerSearch && (
                        <button
                          type="button"
                          onClick={() => setPlayerSearch('')}
                          className="absolute right-1.5 top-1 text-slate-500 hover:text-white text-[10px]"
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* PLAYER LIST - DESIGNED FOR COMPLETE ON-SCREEN VISIBILITY WITHOUT SCROLL */}
                <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                  {rosterViewMode === 'grid_2col' ? (
                    /* VISTA 2 COLUMNAS - SOLO FOTO Y APODO DE LA JUGADORA */
                    <div className={`grid grid-cols-2 gap-1.5 h-full min-h-0 ${(rosterFilter === 'campo' || rosterFilter === 'titulares') && filteredPlayerStats.length <= 11 ? 'overflow-hidden' : 'overflow-y-auto pr-0.5 overscroll-contain'}`}>
                      {filteredPlayerStats.map((p) => {
                        const isSelected = p.playerId === selectedPlayer?.playerId;
                        const isOnField = currentOnFieldIds.has(p.playerId);
                        const displayApodo = (p.apodo && p.apodo.trim().length > 0)
                          ? p.apodo.trim()
                          : p.nombre?.trim() || 'Jugadora';

                        return (
                          <button
                            key={p.playerId}
                            onClick={() => setSelectedPlayerId(p.playerId)}
                            className={`px-2.5 py-2 sm:px-3 sm:py-2 rounded-2xl border text-left transition-all flex items-center gap-3 sm:gap-3.5 cursor-pointer active:scale-[0.99] flex-1 min-h-[58px] sm:min-h-[64px] ${
                              isSelected
                                ? 'bg-cyan-950/90 border-cyan-400 text-white shadow-lg ring-2 ring-cyan-400/50'
                                : isOnField
                                ? 'bg-slate-900/80 border-slate-800 text-slate-200 hover:bg-slate-850 hover:border-slate-700'
                                : 'bg-slate-950/50 border-slate-850 text-slate-400 hover:bg-slate-900/60'
                            }`}
                            title={`Seleccionar ${displayApodo} (${p.nombre} ${p.apellidos})`}
                          >
                            {/* Foto grande de la jugadora */}
                            <div className={`relative w-12 h-12 sm:w-14 sm:h-14 rounded-full overflow-hidden border-2 shrink-0 flex items-center justify-center shadow-md ${
                              isSelected 
                                ? 'border-cyan-400 ring-2 ring-cyan-400/60' 
                                : isOnField 
                                ? 'border-slate-600 bg-slate-800' 
                                : 'border-slate-800 bg-slate-900'
                            }`}>
                              {p.foto_url ? (
                                <img
                                  key={`${p.id || displayApodo}:${p.foto_url}`}
                                  src={p.foto_url}
                                  alt={displayApodo}
                                  className="w-full h-full object-cover object-top"
                                  crossOrigin="anonymous"
                                  referrerPolicy="no-referrer"
                                />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center bg-slate-800 text-slate-300 font-extrabold text-sm sm:text-base uppercase">
                                  {displayApodo.substring(0, 2)}
                                </div>
                              )}
                            </div>

                            {/* Solo el Apodo de la jugadora */}
                            <span className={`font-black text-xs sm:text-sm md:text-base uppercase tracking-tight truncate flex-1 leading-tight ${
                              isSelected ? 'text-cyan-200' : 'text-white'
                            }`}>
                              {displayApodo}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    /* VISTA 1 COLUMNA COMPACTA - EXACTAMENTE AJUSTADA PARA QUE LAS 11 TITULARES QUEPAN COMPLETAS SIN SCROLL */
                    <div className={`h-full min-h-0 flex flex-col justify-between gap-0.5 ${(rosterFilter === 'campo' || rosterFilter === 'titulares') && filteredPlayerStats.length <= 11 ? 'overflow-hidden' : 'overflow-y-auto pr-0.5 overscroll-contain'}`}>
                      {filteredPlayerStats.map((p) => {
                        const isSelected = p.playerId === selectedPlayer?.playerId;
                        const isOnField = currentOnFieldIds.has(p.playerId);
                        const subInfo = playerSubMap.get(p.playerId);

                        return (
                          <button
                            key={p.playerId}
                            onClick={() => setSelectedPlayerId(p.playerId)}
                            className={`w-full flex-1 min-h-0 max-h-[42px] px-2 py-0.5 rounded-xl border text-left transition-all flex items-center justify-between cursor-pointer active:scale-[0.99] ${
                              isSelected
                                ? 'bg-cyan-950/90 border-cyan-400 text-white shadow-md ring-2 ring-cyan-400/40'
                                : isOnField
                                ? 'bg-slate-900/80 border-slate-800 hover:bg-slate-850 hover:border-slate-700 text-slate-200'
                                : 'bg-slate-950/50 border-slate-850 hover:bg-slate-900/60 text-slate-400'
                            }`}
                          >
                            {/* Dorsal + Nombre + Posicion + Minutos */}
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className={`w-5 h-5 rounded-md flex items-center justify-center font-black text-[10px] shrink-0 font-mono shadow-xs ${
                                isSelected 
                                  ? 'bg-cyan-400 text-black font-black' 
                                  : isOnField 
                                  ? (p.titular ? 'bg-blue-600 text-white font-black' : 'bg-emerald-600 text-white font-black') 
                                  : 'bg-slate-800 text-slate-400'
                              }`}>
                                #{p.dorsal || '-'}
                              </span>

                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="font-extrabold text-xs text-white truncate max-w-[105px] sm:max-w-[130px] md:max-w-[150px] leading-none">
                                  {p.nombre} {p.apellidos}
                                </span>
                                
                                <span className="text-[9px] font-black uppercase tracking-tight px-1 py-0.2 rounded bg-slate-800/90 text-cyan-300 border border-slate-700/60 shrink-0 font-mono">
                                  {getPositionAbbr(p.posicionActiva || p.posicion)}
                                </span>

                                <span className="text-[9px] font-bold text-slate-400 font-mono shrink-0">
                                  {p.minutos ?? 0}'
                                </span>
                              </div>
                            </div>

                            {/* Eventos en vivo + Estrella Titular / Badge Sustitución */}
                            <div className="flex items-center gap-1 text-[9px] font-black shrink-0">
                              {(p.goles_metidos || 0) > 0 && (
                                <span className="bg-emerald-500/25 text-emerald-300 border border-emerald-500/40 px-1 py-0.2 rounded leading-none">
                                  ⚽{p.goles_metidos}
                                </span>
                              )}
                              {(p.asistencias || 0) > 0 && (
                                <span className="bg-indigo-500/25 text-indigo-300 border border-indigo-500/40 px-1 py-0.2 rounded leading-none">
                                  🎯{p.asistencias}
                                </span>
                              )}
                              {(p.recuperaciones_balon || 0) > 0 && (
                                <span className="bg-cyan-500/25 text-cyan-300 border border-cyan-500/40 px-1 py-0.2 rounded leading-none">
                                  ⚡{p.recuperaciones_balon}
                                </span>
                              )}
                              {(p.tarjetas_amarillas || 0) > 0 && (
                                <span className="bg-amber-500/30 text-amber-300 border border-amber-500/50 px-1 py-0.2 rounded leading-none">
                                  🟨{p.tarjetas_amarillas}
                                </span>
                              )}
                              {(p.tarjetas_rojas || 0) > 0 && (
                                <span className="bg-red-500/30 text-red-300 border border-red-500/50 px-1 py-0.2 rounded leading-none">
                                  🟥
                                </span>
                              )}
                              {subInfo?.type === 'entra' ? (
                                <span className="bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 px-1 py-0.2 rounded text-[8px] font-black font-mono flex items-center gap-0.5 shrink-0" title={`Entró al campo en min ${subInfo.minuteStr} por ${subInfo.sub.saleNombre}`}>
                                  <span>▲</span>
                                  <span>{subInfo.minuteStr}</span>
                                </span>
                              ) : subInfo?.type === 'sale' ? (
                                <span className="bg-rose-500/20 text-rose-300 border border-rose-500/40 px-1 py-0.2 rounded text-[8px] font-black font-mono flex items-center gap-0.5 shrink-0" title={`Salió del campo en min ${subInfo.minuteStr} por ${subInfo.sub.entraNombre}`}>
                                  <span>▼</span>
                                  <span>{subInfo.minuteStr}</span>
                                </span>
                              ) : p.titular ? (
                                <Star className="w-3 h-3 text-amber-400 fill-amber-400 shrink-0" title="Titular Once Inicial" />
                              ) : null}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {filteredPlayerStats.length === 0 && (
                    <div className="py-8 text-center text-slate-500 text-xs flex flex-col items-center justify-center gap-1.5 flex-1">
                      <Users className="w-6 h-6 opacity-40" />
                      <p className="font-bold">No hay jugadoras en este filtro</p>
                      {(rosterFilter === 'campo' || rosterFilter === 'titulares') && onFieldCount === 0 && (
                        <button
                          type="button"
                          onClick={handleAutoAssignTitulares}
                          className="mt-1 px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow-md cursor-pointer transition-all"
                        >
                          <Zap className="w-3.5 h-3.5 fill-current" />
                          <span>Asignar 11 Titulares Automáticos</span>
                        </button>
                      )}
                      {rosterFilter !== 'todas' && (
                        <button
                          type="button"
                          onClick={() => { setRosterFilter('todas'); setPlayerSearch(''); }}
                          className="text-[11px] text-cyan-400 hover:underline font-bold mt-1"
                        >
                          Ver todas las jugadoras ({playerStats.length})
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Footer status bar */}
                {(rosterFilter !== 'titulares' && rosterFilter !== 'campo') && (
                  <div className="pt-1.5 border-t border-slate-800 text-[9px] text-slate-500 flex items-center justify-between shrink-0">
                    <span className="font-mono">En campo: {onFieldCount}/11 • Banquillo: {benchCount} • Total: {playerStats.length}</span>
                    {rosterFilter !== 'todas' && (
                      <button
                        type="button"
                        onClick={() => setRosterFilter('todas')}
                        className="text-cyan-400 font-bold hover:underline"
                      >
                        Mostrar todas
                      </button>
                    )}
                  </div>
                )}

              </div>

              {/* RIGHT PANEL: SELECTED PLAYER DETAILS + HIGH-RESPONSIVE STATS KEYPAD */}
              {selectedPlayer ? (() => {
                const activePos = selectedPlayer.posicionActiva || getDefaultCampoPosition(selectedPlayer.posicion);
                const currentPosStats = selectedPlayer.stats_por_posicion?.[activePos] || {};
                const posMinutos = currentPosStats.minutos ?? selectedPlayer.minutos ?? 0;
                const recordedPositions = Object.keys(selectedPlayer.stats_por_posicion || {});
                const hasMultiplePositions = recordedPositions.length > 1;

                return (
                  <div className="flex-1 min-w-0 flex flex-col h-full min-h-0 gap-2.5 overflow-y-auto pr-1">
                    
                    {/* Selected Player Profile Card (Generous, Touch-Safe on iPad) */}
                    <div className="bg-gradient-to-r from-slate-950 via-[#0a1526] to-slate-950 border border-cyan-500/40 p-3 sm:p-3.5 rounded-2xl flex flex-wrap items-center justify-between gap-3 shrink-0 shadow-md">
                      {/* 1. Player Identity */}
                      <div className="flex items-center gap-3">
                        <div className="w-11 h-11 rounded-xl bg-cyan-500/20 border border-cyan-500/40 flex items-center justify-center font-black text-cyan-300 text-lg font-mono shrink-0 shadow-inner">
                          #{selectedPlayer.dorsal || '-'}
                        </div>
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[10px] font-black uppercase text-cyan-400 tracking-wider">
                              Jugadora en Seguimiento
                            </span>
                            <span className="text-[10px] font-extrabold text-slate-300 uppercase bg-slate-800 px-2 py-0.5 rounded-md">
                              {selectedPlayer.posicion}
                            </span>
                            {selectedPlayer.isConvocada && (
                              <span className="text-[9px] font-black text-emerald-400 uppercase bg-emerald-950/60 border border-emerald-800 px-1.5 py-0.2 rounded">
                                ✓ Convocada
                              </span>
                            )}
                            {currentOnFieldIds.has(selectedPlayer.playerId) ? (
                              <span className="text-[9px] font-black text-emerald-300 uppercase bg-emerald-950/80 border border-emerald-500/60 px-1.5 py-0.2 rounded flex items-center gap-0.5 shadow-xs">
                                <span>🟢</span>
                                <span>En Campo</span>
                              </span>
                            ) : (
                              <span className="text-[9px] font-black text-amber-300 uppercase bg-amber-950/80 border border-amber-600/60 px-1.5 py-0.2 rounded flex items-center gap-0.5 shadow-xs">
                                <span>⏸️</span>
                                <span>Banquillo</span>
                              </span>
                            )}
                            {selectedPlayer.titular && (
                              <span className="text-[9px] font-black text-blue-300 uppercase bg-blue-950/80 border border-blue-600/60 px-1.5 py-0.2 rounded flex items-center gap-0.5 shadow-xs">
                                <span>★</span>
                                <span>Once Inicial</span>
                              </span>
                            )}
                            {playerSubMap.has(selectedPlayer.playerId) && (
                              <span className="text-[9px] font-black text-cyan-300 uppercase bg-cyan-950/80 border border-cyan-500/60 px-1.5 py-0.2 rounded flex items-center gap-0.5 shadow-xs">
                                <span>🔄</span>
                                <span>
                                  {playerSubMap.get(selectedPlayer.playerId)?.type === 'entra'
                                    ? `Entró Min ${playerSubMap.get(selectedPlayer.playerId)?.minuteStr} por ${playerSubMap.get(selectedPlayer.playerId)?.sub.saleNombre}`
                                    : `Salió Min ${playerSubMap.get(selectedPlayer.playerId)?.minuteStr} por ${playerSubMap.get(selectedPlayer.playerId)?.sub.entraNombre}`}
                                </span>
                              </span>
                            )}
                          </div>
                          <h4 className="font-extrabold text-base sm:text-lg text-white leading-tight mt-0.5">
                            {selectedPlayer.nombre} {selectedPlayer.apellidos}
                          </h4>
                        </div>
                      </div>

                      {/* 2. POSITION DROPDOWN SELECTOR (Modern Convocatoria Official Theme) */}
                      <div className="flex-1 min-w-[240px] max-w-sm bg-gradient-to-r from-[#0B1528] via-slate-900 to-[#0B1528] border border-cyan-500/50 hover:border-cyan-400 rounded-xl p-2 sm:px-3 sm:py-2 shadow-[0_0_20px_rgba(6,182,212,0.15)] transition-all">
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-cyan-300">
                            <Compass className="w-3.5 h-3.5 text-cyan-400 animate-pulse shrink-0" />
                            <span>Posición en Campo</span>
                          </div>
                          {hasMultiplePositions && (
                            <span className="text-[9px] font-bold text-cyan-300 bg-cyan-950/90 border border-cyan-500/40 px-1.5 py-0.2 rounded-full">
                              {recordedPositions.length} posiciones
                            </span>
                          )}
                        </div>

                        <div className="relative">
                          <select
                            value={activePos}
                            onChange={(e) => handlePositionChange(selectedPlayer.playerId, e.target.value)}
                            className="w-full bg-slate-950/95 text-white font-extrabold text-xs sm:text-sm py-1.5 pl-2.5 pr-8 rounded-lg border border-cyan-500/60 hover:border-cyan-300 focus:outline-none focus:ring-2 focus:ring-cyan-400/40 appearance-none cursor-pointer tracking-wide shadow-inner"
                          >
                            <optgroup label="Portería" className="bg-slate-900 text-slate-300 font-bold">
                              <option value="Portero" className="bg-slate-950 text-white py-1">🧤 Portero</option>
                            </optgroup>
                            <optgroup label="Defensa" className="bg-slate-900 text-slate-300 font-bold">
                              <option value="Central Diestro" className="bg-slate-950 text-white py-1">🛡️ Central Diestro</option>
                              <option value="Central Zurdo" className="bg-slate-950 text-white py-1">🛡️ Central Zurdo</option>
                              <option value="Lateral Derecho" className="bg-slate-950 text-white py-1">🏃 Lateral Derecho</option>
                              <option value="Lateral Izquierdo" className="bg-slate-950 text-white py-1">🏃 Lateral Izquierdo</option>
                            </optgroup>
                            <optgroup label="Mediocampo" className="bg-slate-900 text-slate-300 font-bold">
                              <option value="Medio Centro" className="bg-slate-950 text-white py-1">🧠 Medio Centro</option>
                              <option value="Interior Derecha" className="bg-slate-950 text-white py-1">⚡ Interior Derecha</option>
                              <option value="Interior Izquierda" className="bg-slate-950 text-white py-1">⚡ Interior Izquierda</option>
                            </optgroup>
                            <optgroup label="Delantera / Extremos" className="bg-slate-900 text-slate-300 font-bold">
                              <option value="Extremo Derecha" className="bg-slate-950 text-white py-1">🚀 Extremo Derecha</option>
                              <option value="Extremo Izquierda" className="bg-slate-950 text-white py-1">🚀 Extremo Izquierda</option>
                              <option value="Delantero" className="bg-slate-950 text-white py-1">🎯 Delantero</option>
                            </optgroup>
                          </select>
                          <ChevronDown className="w-4 h-4 text-cyan-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        </div>

                        <div className="flex items-center justify-between text-[9px] text-slate-400 font-medium mt-1">
                          <div className="flex items-center gap-1 truncate">
                            <span className="truncate">Registrando para:</span>
                            <span className="font-black text-cyan-300 truncate ml-1">{activePos}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setActiveTab('campo')}
                            className="text-emerald-400 hover:text-emerald-300 font-black hover:underline flex items-center gap-0.5 shrink-0 ml-2 cursor-pointer bg-emerald-950/60 px-1.5 py-0.5 rounded border border-emerald-500/30"
                            title="Ver colocación en la pizarra táctica del campo"
                          >
                            <span>Ver en Campo</span>
                            <ChevronRight className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      {/* 3. Minutes & Balance Badges */}
                      <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
                        {/* Minutes in Active Position */}
                        <div className="bg-slate-900/90 border border-cyan-500/30 rounded-xl px-3 py-1.5 text-center min-w-[115px]">
                          <div className="flex items-center justify-center gap-1 text-[9px] font-bold text-slate-300 uppercase">
                            <Clock className="w-3 h-3 text-cyan-400" />
                            <span className="truncate">Minutos ({activePos.split(' ')[0]})</span>
                          </div>
                          <div className="flex items-center justify-center gap-1.5 mt-0.5">
                            <button
                              type="button"
                              onClick={() => adjustPositionMinutes(selectedPlayer.playerId, -5)}
                              className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs flex items-center justify-center cursor-pointer font-bold"
                              title="Restar 5 min a esta posición"
                            >
                              -
                            </button>
                            <span className="text-sm font-black text-cyan-300 font-mono">
                              {posMinutos}'
                            </span>
                            <button
                              type="button"
                              onClick={() => adjustPositionMinutes(selectedPlayer.playerId, 5)}
                              className="w-5 h-5 rounded bg-cyan-600 hover:bg-cyan-500 text-black text-xs font-black flex items-center justify-center cursor-pointer"
                              title="Sumar 5 min a esta posición"
                            >
                              +
                            </button>
                          </div>
                          {hasMultiplePositions && (
                            <span className="text-[9px] text-slate-400 block font-mono">
                              Total: {selectedPlayer.minutos ?? 0}'
                            </span>
                          )}
                        </div>

                        {/* Balance */}
                        <div className="bg-slate-900/80 border border-slate-800 rounded-xl px-3 py-1.5 text-center min-w-[95px]">
                          <span className="text-[9px] font-bold text-slate-400 uppercase block">Balance Balones</span>
                          <span className={`text-sm font-black font-mono ${
                            ((selectedPlayer.recuperaciones_balon || 0) - (selectedPlayer.perdidas_balon || 0)) >= 0 
                              ? 'text-cyan-400' 
                              : 'text-amber-400'
                          }`}>
                            {((selectedPlayer.recuperaciones_balon || 0) - (selectedPlayer.perdidas_balon || 0)) > 0 ? '+' : ''}
                            {(selectedPlayer.recuperaciones_balon || 0) - (selectedPlayer.perdidas_balon || 0)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* 10-KEYPAD ACTION CARDS GRID - Fully Responsive for iPad Portrait & Landscape */}
                    <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2 sm:gap-2.5">
                      
                      {/* 1. Gol a Favor ⚽ */}
                      <div className="bg-emerald-950/40 border border-emerald-500/40 hover:border-emerald-500/70 p-2.5 rounded-xl flex flex-col justify-between gap-1.5 shadow-sm transition-colors">
                        <div className="flex items-center justify-between gap-1">
                          <div className="flex items-center gap-1.5 text-emerald-400 text-xs font-black">
                            <Target className="w-4 h-4 shrink-0" />
                            <span className="truncate">Gol a Favor</span>
                          </div>
                          <div className="text-right">
                            <span className="text-xl font-black text-emerald-300 font-mono">
                              {currentPosStats.goles_metidos || 0}
                            </span>
                            {hasMultiplePositions && (selectedPlayer.goles_metidos || 0) !== (currentPosStats.goles_metidos || 0) && (
                              <span className="block text-[9px] text-slate-400 font-mono leading-none">
                                Total: {selectedPlayer.goles_metidos || 0}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 pt-1">
                          <Button
                            type="button"
                            onClick={() => adjustPlayerStat(selectedPlayer.playerId, 'goles_metidos', -1)}
                            variant="outline"
                            size="sm"
                            className="h-9 w-9 p-0 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/20 active:scale-95 font-black cursor-pointer rounded-lg shrink-0"
                            title="Restar 1 gol en esta posición"
                          >
                            <Minus className="w-4 h-4" />
                          </Button>
                          <Button
                            type="button"
                            onClick={() => adjustPlayerStat(selectedPlayer.playerId, 'goles_metidos', 1)}
                            size="sm"
                            className="h-9 flex-1 bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white font-black text-xs cursor-pointer rounded-lg shadow-sm flex items-center justify-center gap-1 px-1.5"
                          >
                            <Plus className="w-4 h-4 shrink-0" /> <span>+1 Gol ({activePos.split(' ')[0]})</span>
                          </Button>
                        </div>
                      </div>

                      {/* 2. Asistencia de Gol 🎯 */}
                      <div className="bg-indigo-950/40 border border-indigo-500/40 hover:border-indigo-500/70 p-2.5 rounded-xl flex flex-col justify-between gap-1.5 shadow-sm transition-colors">
                        <div className="flex items-center justify-between gap-1">
                          <div className="flex items-center gap-1.5 text-indigo-300 text-xs font-black">
                            <Award className="w-4 h-4 text-indigo-400 shrink-0" />
                            <span className="truncate">Asistencia</span>
                          </div>
                          <div className="text-right">
                            <span className="text-xl font-black text-indigo-300 font-mono">
                              {currentPosStats.asistencias || 0}
                            </span>
                            {hasMultiplePositions && (selectedPlayer.asistencias || 0) !== (currentPosStats.asistencias || 0) && (
                              <span className="block text-[9px] text-slate-400 font-mono leading-none">
                                Total: {selectedPlayer.asistencias || 0}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 pt-1">
                          <Button
                            type="button"
                            onClick={() => adjustPlayerStat(selectedPlayer.playerId, 'asistencias', -1)}
                            variant="outline"
                            size="sm"
                            className="h-9 w-9 p-0 border-indigo-500/40 text-indigo-300 hover:bg-indigo-500/20 active:scale-95 font-black cursor-pointer rounded-lg shrink-0"
                            title="Restar 1 asistencia en esta posición"
                          >
                            <Minus className="w-4 h-4" />
                          </Button>
                          <Button
                            type="button"
                            onClick={() => adjustPlayerStat(selectedPlayer.playerId, 'asistencias', 1)}
                            size="sm"
                            className="h-9 flex-1 bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-white font-black text-xs cursor-pointer rounded-lg shadow-sm flex items-center justify-center gap-1 px-1.5"
                          >
                            <Plus className="w-4 h-4 shrink-0" /> <span>+1 Asist</span>
                          </Button>
                        </div>
                      </div>

                      {/* 3. Gol en Contra / Encajado 🥅 */}
                      <div className="bg-rose-950/40 border border-rose-500/40 hover:border-rose-500/70 p-2.5 rounded-xl flex flex-col justify-between gap-1.5 shadow-sm transition-colors">
                        <div className="flex items-center justify-between gap-1">
                          <div className="flex items-center gap-1.5 text-rose-400 text-xs font-black">
                            <ShieldAlert className="w-4 h-4 shrink-0" />
                            <span className="truncate">Gol Encajado</span>
                          </div>
                          <div className="text-right">
                            <span className="text-xl font-black text-rose-300 font-mono">
                              {currentPosStats.goles_encajados || 0}
                            </span>
                            {hasMultiplePositions && (selectedPlayer.goles_encajados || 0) !== (currentPosStats.goles_encajados || 0) && (
                              <span className="block text-[9px] text-slate-400 font-mono leading-none">
                                Total: {selectedPlayer.goles_encajados || 0}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 pt-1">
                          <Button
                            type="button"
                            onClick={() => adjustPlayerStat(selectedPlayer.playerId, 'goles_encajados', -1)}
                            variant="outline"
                            size="sm"
                            className="h-9 w-9 p-0 border-rose-500/40 text-rose-300 hover:bg-rose-500/20 active:scale-95 font-black cursor-pointer rounded-lg shrink-0"
                            title="Restar 1 gol encajado"
                          >
                            <Minus className="w-4 h-4" />
                          </Button>
                          <Button
                            type="button"
                            onClick={() => adjustPlayerStat(selectedPlayer.playerId, 'goles_encajados', 1)}
                            size="sm"
                            className="h-9 flex-1 bg-rose-600 hover:bg-rose-500 active:scale-95 text-white font-black text-xs cursor-pointer rounded-lg shadow-sm flex items-center justify-center gap-1 px-1.5"
                          >
                            <Plus className="w-4 h-4 shrink-0" /> <span>+1 Encaj</span>
                          </Button>
                        </div>
                      </div>

                      {/* 4. Recuperaciones de Balón ⚡ */}
                      <div className="bg-cyan-950/40 border border-cyan-500/40 hover:border-cyan-500/70 p-2.5 rounded-xl flex flex-col justify-between gap-1.5 shadow-sm transition-colors">
                        <div className="flex items-center justify-between gap-1">
                          <div className="flex items-center gap-1.5 text-cyan-400 text-xs font-black">
                            <Zap className="w-4 h-4 shrink-0" />
                            <span className="truncate">Recuperación</span>
                          </div>
                          <div className="text-right">
                            <span className="text-xl font-black text-cyan-300 font-mono">
                              {currentPosStats.recuperaciones_balon || 0}
                            </span>
                            {hasMultiplePositions && (selectedPlayer.recuperaciones_balon || 0) !== (currentPosStats.recuperaciones_balon || 0) && (
                              <span className="block text-[9px] text-slate-400 font-mono leading-none">
                                Total: {selectedPlayer.recuperaciones_balon || 0}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 pt-1">
                          <Button
                            type="button"
                            onClick={() => adjustPlayerStat(selectedPlayer.playerId, 'recuperaciones_balon', -1)}
                            variant="outline"
                            size="sm"
                            className="h-9 w-9 p-0 border-cyan-500/40 text-cyan-300 hover:bg-cyan-500/20 active:scale-95 font-black cursor-pointer rounded-lg shrink-0"
                            title="Restar 1 recuperación"
                          >
                            <Minus className="w-4 h-4" />
                          </Button>
                          <Button
                            type="button"
                            onClick={() => adjustPlayerStat(selectedPlayer.playerId, 'recuperaciones_balon', 1)}
                            size="sm"
                            className="h-9 flex-1 bg-cyan-500 hover:bg-cyan-400 active:scale-95 text-black font-black text-xs cursor-pointer rounded-lg shadow-sm flex items-center justify-center gap-1 px-1.5"
                          >
                            <Plus className="w-4 h-4 shrink-0" /> <span>+1 Recup</span>
                          </Button>
                        </div>
                      </div>

                      {/* 5. Pérdidas de Balón ⚠️ */}
                      <div className="bg-amber-950/40 border border-amber-500/40 hover:border-amber-500/70 p-2.5 rounded-xl flex flex-col justify-between gap-1.5 shadow-sm transition-colors">
                        <div className="flex items-center justify-between gap-1">
                          <div className="flex items-center gap-1.5 text-amber-400 text-xs font-black">
                            <AlertTriangle className="w-4 h-4 shrink-0" />
                            <span className="truncate">Pérdida Balón</span>
                          </div>
                          <div className="text-right">
                            <span className="text-xl font-black text-amber-300 font-mono">
                              {currentPosStats.perdidas_balon || 0}
                            </span>
                            {hasMultiplePositions && (selectedPlayer.perdidas_balon || 0) !== (currentPosStats.perdidas_balon || 0) && (
                              <span className="block text-[9px] text-slate-400 font-mono leading-none">
                                Total: {selectedPlayer.perdidas_balon || 0}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 pt-1">
                          <Button
                            type="button"
                            onClick={() => adjustPlayerStat(selectedPlayer.playerId, 'perdidas_balon', -1)}
                            variant="outline"
                            size="sm"
                            className="h-9 w-9 p-0 border-amber-500/40 text-amber-300 hover:bg-amber-500/20 active:scale-95 font-black cursor-pointer rounded-lg shrink-0"
                            title="Restar 1 pérdida"
                          >
                            <Minus className="w-4 h-4" />
                          </Button>
                          <Button
                            type="button"
                            onClick={() => adjustPlayerStat(selectedPlayer.playerId, 'perdidas_balon', 1)}
                            size="sm"
                            className="h-9 flex-1 bg-amber-500 hover:bg-amber-400 active:scale-95 text-black font-black text-xs cursor-pointer rounded-lg shadow-sm flex items-center justify-center gap-1 px-1.5"
                          >
                            <Plus className="w-4 h-4 shrink-0" /> <span>+1 Pérdida</span>
                          </Button>
                        </div>
                      </div>

                      {/* 6. Tarjeta Amarilla 🟨 */}
                      <div className="bg-yellow-950/40 border border-yellow-500/40 hover:border-yellow-500/70 p-2.5 rounded-xl flex flex-col justify-between gap-1.5 shadow-sm transition-colors">
                        <div className="flex items-center justify-between gap-1">
                          <div className="flex items-center gap-1.5 text-yellow-400 text-xs font-black">
                            <span className="w-3 h-4 bg-yellow-400 rounded-xs inline-block shadow-sm shrink-0" />
                            <span className="truncate">Amarilla</span>
                          </div>
                          <div className="text-right">
                            <span className="text-xl font-black text-yellow-400 font-mono">
                              {currentPosStats.tarjetas_amarillas || 0}
                            </span>
                            {hasMultiplePositions && (selectedPlayer.tarjetas_amarillas || 0) !== (currentPosStats.tarjetas_amarillas || 0) && (
                              <span className="block text-[9px] text-slate-400 font-mono leading-none">
                                Total: {selectedPlayer.tarjetas_amarillas || 0}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 pt-1">
                          <Button
                            type="button"
                            onClick={() => adjustPlayerStat(selectedPlayer.playerId, 'tarjetas_amarillas', -1)}
                            variant="outline"
                            size="sm"
                            className="h-9 w-9 p-0 border-yellow-500/40 text-yellow-300 hover:bg-yellow-500/20 active:scale-95 font-black cursor-pointer rounded-lg shrink-0"
                            title="Restar 1 amarilla"
                          >
                            <Minus className="w-4 h-4" />
                          </Button>
                          <Button
                            type="button"
                            onClick={() => adjustPlayerStat(selectedPlayer.playerId, 'tarjetas_amarillas', 1)}
                            size="sm"
                            className="h-9 flex-1 bg-yellow-500 hover:bg-yellow-400 active:scale-95 text-black font-black text-xs cursor-pointer rounded-lg shadow-sm flex items-center justify-center gap-1 px-1.5"
                          >
                            <Plus className="w-4 h-4 shrink-0" /> <span>+1 Amarilla</span>
                          </Button>
                        </div>
                      </div>

                      {/* 7. Tarjeta Roja 🟥 */}
                      <div className="bg-red-950/40 border border-red-500/40 hover:border-red-500/70 p-2.5 rounded-xl flex flex-col justify-between gap-1.5 shadow-sm transition-colors">
                        <div className="flex items-center justify-between gap-1">
                          <div className="flex items-center gap-1.5 text-red-400 text-xs font-black">
                            <span className="w-3 h-4 bg-red-600 rounded-xs inline-block shadow-sm shrink-0" />
                            <span className="truncate">Roja</span>
                          </div>
                          <div className="text-right">
                            <span className="text-xl font-black text-red-400 font-mono">
                              {currentPosStats.tarjetas_rojas || 0}
                            </span>
                            {hasMultiplePositions && (selectedPlayer.tarjetas_rojas || 0) !== (currentPosStats.tarjetas_rojas || 0) && (
                              <span className="block text-[9px] text-slate-400 font-mono leading-none">
                                Total: {selectedPlayer.tarjetas_rojas || 0}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 pt-1">
                          <Button
                            type="button"
                            onClick={() => adjustPlayerStat(selectedPlayer.playerId, 'tarjetas_rojas', -1)}
                            variant="outline"
                            size="sm"
                            className="h-9 w-9 p-0 border-red-500/40 text-red-300 hover:bg-red-500/20 active:scale-95 font-black cursor-pointer rounded-lg shrink-0"
                            title="Restar 1 roja"
                          >
                            <Minus className="w-4 h-4" />
                          </Button>
                          <Button
                            type="button"
                            onClick={() => adjustPlayerStat(selectedPlayer.playerId, 'tarjetas_rojas', 1)}
                            size="sm"
                            className="h-9 flex-1 bg-red-600 hover:bg-red-500 active:scale-95 text-white font-black text-xs cursor-pointer rounded-lg shadow-sm flex items-center justify-center gap-1 px-1.5"
                          >
                            <Plus className="w-4 h-4 shrink-0" /> <span>+1 Roja</span>
                          </Button>
                        </div>
                      </div>

                      {/* 8. Titular o Suplente ⭐ */}
                      <div className={`p-2.5 rounded-xl flex flex-col justify-between gap-1.5 shadow-sm transition-all border ${
                        selectedPlayer.titular 
                          ? 'bg-blue-950/40 border-blue-500/60 shadow-blue-950/30' 
                          : selectedPlayer.suplente 
                          ? 'bg-amber-950/30 border-amber-500/60 shadow-amber-950/30' 
                          : 'bg-slate-950/50 border-slate-800 hover:border-slate-700'
                      }`}>
                        <div className="flex items-center justify-between gap-1">
                          <div className="flex items-center gap-1.5 text-xs font-black">
                            <UserCheck className={`w-4 h-4 shrink-0 ${
                              selectedPlayer.titular ? 'text-blue-400' : selectedPlayer.suplente ? 'text-amber-400' : 'text-slate-400'
                            }`} />
                            <span className={`truncate ${
                              selectedPlayer.titular ? 'text-blue-300' : selectedPlayer.suplente ? 'text-amber-300' : 'text-slate-300'
                            }`}>
                              Titular / Suplente
                            </span>
                          </div>
                          <span className={`text-[11px] font-black uppercase font-mono px-2 py-0.5 rounded-md border tracking-wider ${
                            selectedPlayer.titular 
                              ? 'text-blue-300 bg-blue-900/60 border-blue-500/50' 
                              : selectedPlayer.suplente 
                              ? 'text-amber-300 bg-amber-900/60 border-amber-500/50' 
                              : 'text-slate-500 bg-slate-900 border-slate-800'
                          }`}>
                            {selectedPlayer.titular ? '★ TITULAR' : selectedPlayer.suplente ? '🔄 SUPLENTE' : 'SIN ASIGNAR'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 pt-1">
                          <Button
                            type="button"
                            onClick={() => setPlayerRole(selectedPlayer.playerId, 'titular')}
                            size="sm"
                            className={`h-9 flex-1 font-black text-xs cursor-pointer rounded-lg shadow-sm flex items-center justify-center gap-1 px-1.5 transition-all active:scale-95 border ${
                              selectedPlayer.titular
                                ? 'bg-blue-600 hover:bg-blue-500 text-white border-blue-400 ring-2 ring-blue-400/40 shadow-md'
                                : 'bg-slate-900/90 hover:bg-slate-800 text-slate-300 border-slate-750'
                            }`}
                            title={selectedPlayer.titular ? 'Pulsar para desmarcar' : 'Marcar como Titular'}
                          >
                            <span className="text-sm">★</span>
                            <span>Titular</span>
                          </Button>
                          <Button
                            type="button"
                            onClick={() => setPlayerRole(selectedPlayer.playerId, 'suplente')}
                            size="sm"
                            className={`h-9 flex-1 font-black text-xs cursor-pointer rounded-lg shadow-sm flex items-center justify-center gap-1 px-1.5 transition-all active:scale-95 border ${
                              selectedPlayer.suplente
                                ? 'bg-amber-600 hover:bg-amber-500 text-white border-amber-400 ring-2 ring-amber-400/40 shadow-md'
                                : 'bg-slate-900/90 hover:bg-slate-800 text-slate-300 border-slate-750'
                            }`}
                            title={selectedPlayer.suplente ? 'Pulsar para desmarcar' : 'Marcar como Suplente'}
                          >
                            <span className="text-sm">🔄</span>
                            <span>Suplente</span>
                          </Button>
                        </div>
                      </div>

                    </div>

                    {/* TABLA / DESGLOSE POR POSICIONES EN EL PARTIDO (Estilo Convocatoria Oficial Moderno) */}
                    <div className="bg-gradient-to-br from-slate-950 via-[#0B1528] to-slate-950 border border-cyan-500/30 rounded-2xl p-3 sm:p-3.5 shadow-md flex flex-col gap-2 shrink-0">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2">
                        <div className="flex items-center gap-2">
                          <div className="w-6 h-6 rounded-lg bg-cyan-500/20 border border-cyan-500/40 flex items-center justify-center text-cyan-400">
                            <Layers className="w-3.5 h-3.5" />
                          </div>
                          <div>
                            <h5 className="text-xs font-black uppercase text-white tracking-wide flex items-center gap-1.5">
                              <span>Estadísticas por Posición en el Campo</span>
                              <span className="text-[10px] text-cyan-400 font-bold font-mono">
                                ({selectedPlayer.nombre} #{selectedPlayer.dorsal})
                              </span>
                            </h5>
                            <p className="text-[10px] text-slate-400">
                              Las acciones se registran asociadas a la posición que la jugadora ocupa en cada momento
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <span className="text-[10px] text-slate-400 font-semibold">Posición actual:</span>
                          <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-cyan-500/20 text-cyan-300 border border-cyan-500/50">
                            📍 {activePos}
                          </span>
                        </div>
                      </div>

                      {/* Table of positions */}
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs border-collapse min-w-[580px]">
                          <thead>
                            <tr className="text-[10px] font-black uppercase text-slate-400 border-b border-slate-850">
                              <th className="py-2 px-2.5">Posición Táctica</th>
                              <th className="py-2 px-2 text-center">Minutos</th>
                              <th className="py-2 px-2 text-center text-emerald-400">Goles</th>
                              <th className="py-2 px-2 text-center text-indigo-400">Asist.</th>
                              <th className="py-2 px-2 text-center text-rose-400">Encaj.</th>
                              <th className="py-2 px-2 text-center text-cyan-400">Recup.</th>
                              <th className="py-2 px-2 text-center text-amber-400">Pérdidas</th>
                              <th className="py-2 px-2 text-center text-yellow-400">Tarjetas (A/R)</th>
                              <th className="py-2 px-2 text-right">Acción</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-900">
                            {recordedPositions.map((posKey) => {
                              const rec = selectedPlayer.stats_por_posicion?.[posKey] || {};
                              const isCurrentActive = posKey === activePos;

                              return (
                                <tr
                                  key={posKey}
                                  className={`transition-colors ${
                                    isCurrentActive 
                                      ? 'bg-cyan-950/40 font-bold border-l-2 border-l-cyan-400' 
                                      : 'hover:bg-slate-900/40'
                                  }`}
                                >
                                  <td className="py-2 px-2.5">
                                    <div className="flex items-center gap-1.5">
                                      <span className="font-extrabold text-white">{posKey}</span>
                                      {isCurrentActive && (
                                        <span className="text-[8px] font-black bg-cyan-500 text-black px-1.5 py-0.2 rounded-full uppercase tracking-wider">
                                          Activa
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                  <td className="py-2 px-2 text-center font-mono font-black text-slate-200">
                                    {rec.minutos ?? 0}'
                                  </td>
                                  <td className="py-2 px-2 text-center font-mono font-black text-emerald-300">
                                    {rec.goles_metidos ?? 0}
                                  </td>
                                  <td className="py-2 px-2 text-center font-mono font-black text-indigo-300">
                                    {rec.asistencias ?? 0}
                                  </td>
                                  <td className="py-2 px-2 text-center font-mono font-black text-rose-300">
                                    {rec.goles_encajados ?? 0}
                                  </td>
                                  <td className="py-2 px-2 text-center font-mono font-black text-cyan-300">
                                    {rec.recuperaciones_balon ?? 0}
                                  </td>
                                  <td className="py-2 px-2 text-center font-mono font-black text-amber-300">
                                    {rec.perdidas_balon ?? 0}
                                  </td>
                                  <td className="py-2 px-2 text-center font-mono text-slate-300">
                                    <span className="text-yellow-400">{rec.tarjetas_amarillas ?? 0}</span>
                                    <span className="text-slate-600 mx-0.5">/</span>
                                    <span className="text-red-400">{rec.tarjetas_rojas ?? 0}</span>
                                  </td>
                                  <td className="py-2 px-2 text-right">
                                    {!isCurrentActive ? (
                                      <button
                                        type="button"
                                        onClick={() => handlePositionChange(selectedPlayer.playerId, posKey)}
                                        className="text-[10px] font-bold text-cyan-400 hover:text-cyan-300 bg-cyan-950/60 border border-cyan-500/40 hover:border-cyan-400 px-2 py-0.5 rounded-md transition-all cursor-pointer"
                                      >
                                        Cambiar aquí
                                      </button>
                                    ) : (
                                      <span className="text-[10px] text-cyan-400 font-bold px-2 py-0.5">
                                        Registrando
                                      </span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                          {recordedPositions.length > 1 && (
                            <tfoot>
                              <tr className="border-t border-slate-800 bg-slate-900/80 font-black text-white text-[11px]">
                                <td className="py-2 px-2.5 text-cyan-300 uppercase">
                                  Total Acumulado ({recordedPositions.length} posiciones)
                                </td>
                                <td className="py-2 px-2 text-center font-mono text-cyan-300">
                                  {selectedPlayer.minutos ?? 0}'
                                </td>
                                <td className="py-2 px-2 text-center font-mono text-emerald-400">
                                  {selectedPlayer.goles_metidos ?? 0}
                                </td>
                                <td className="py-2 px-2 text-center font-mono text-indigo-400">
                                  {selectedPlayer.asistencias ?? 0}
                                </td>
                                <td className="py-2 px-2 text-center font-mono text-rose-400">
                                  {selectedPlayer.goles_encajados ?? 0}
                                </td>
                                <td className="py-2 px-2 text-center font-mono text-cyan-400">
                                  {selectedPlayer.recuperaciones_balon ?? 0}
                                </td>
                                <td className="py-2 px-2 text-center font-mono text-amber-400">
                                  {selectedPlayer.perdidas_balon ?? 0}
                                </td>
                                <td className="py-2 px-2 text-center font-mono">
                                  <span className="text-yellow-400">{selectedPlayer.tarjetas_amarillas ?? 0}</span>
                                  <span className="text-slate-600 mx-0.5">/</span>
                                  <span className="text-red-400">{selectedPlayer.tarjetas_rojas ?? 0}</span>
                                </td>
                                <td className="py-2 px-2 text-right text-slate-400 text-[10px]">
                                  Global
                                </td>
                              </tr>
                            </tfoot>
                          )}
                        </table>
                      </div>
                    </div>

                    {/* RECENT FEED / CONFIRMATION TICKER (Ideal for iPad live coaches) */}
                    <div className="bg-slate-950/70 border border-slate-850 p-2.5 rounded-xl flex flex-col gap-1 shrink-0">
                      <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1">
                        <Clock className="w-3 h-3 text-cyan-400" />
                        <span>Últimas acciones registradas</span>
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {eventLogs.slice(0, 4).map((log) => (
                          <span
                            key={log.id}
                            className="text-[10px] font-semibold bg-slate-900 border border-slate-800 text-slate-300 px-2 py-0.5 rounded-md flex items-center gap-1 animate-in fade-in"
                          >
                            <span className="text-cyan-400 font-mono text-[9px]">{log.time}</span>
                            <span>{log.text}</span>
                          </span>
                        ))}
                        {eventLogs.length === 0 && (
                          <span className="text-[10px] text-slate-500 italic">
                            Pulsa sobre los botones + / - para registrar estadísticas en directo según la posición seleccionada
                          </span>
                        )}
                      </div>
                    </div>

                  </div>
                );
              })() : (
                <div className="flex-1 flex items-center justify-center p-8 text-slate-500 text-xs">
                  Selecciona una jugadora de la lista para registrar estadísticas
                </div>
              )}

            </div>
          )}

          {/* TAB 2: MATRIZ DE JUGADORAS (Planilla completa con scroll horizontal adaptado) */}
          {activeTab === 'matriz' && (
            <div className="space-y-3 h-full flex flex-col min-h-0">
              <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div>
                  <h4 className="text-xs sm:text-sm font-extrabold text-white uppercase tracking-wider">
                    Planilla Completa de Estadísticas ({playerStats.length} Jugadoras)
                  </h4>
                  <p className="text-[11px] text-slate-400">
                    Edita los minutos jugados y las métricas de todas las jugadoras del equipo
                  </p>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setRosterFilter('todas')}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      rosterFilter === 'todas' ? 'bg-cyan-500 text-black' : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    Todas ({playerStats.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setRosterFilter('titulares')}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      rosterFilter === 'titulares' ? 'bg-blue-600 text-white font-black' : 'bg-slate-800 text-slate-300'
                    }`}
                    title="Filtrar por jugadoras titulares"
                  >
                    Titulares ({titularesCount}/11)
                  </button>
                  <button
                    type="button"
                    onClick={() => setRosterFilter('convocadas')}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      rosterFilter === 'convocadas' ? 'bg-cyan-500 text-black' : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    Convocadas ({convocadasCount})
                  </button>
                </div>
              </div>

              {/* Banner Aviso 11 Titulares en Matriz */}
              {titularesCount === 11 ? (
                <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-emerald-950/80 border border-emerald-500/50 text-xs text-emerald-300 font-bold shrink-0 shadow-sm animate-in fade-in">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>¡Aviso: Once inicial completo! Ya tienes 11 jugadoras puestas de titulares.</span>
                  </div>
                  <span className="bg-emerald-500 text-slate-950 px-2 py-0.5 rounded font-black text-[10px] font-mono shrink-0">
                    11 / 11 TITULARES
                  </span>
                </div>
              ) : titularesCount > 11 ? (
                <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-amber-950/80 border border-amber-500/50 text-xs text-amber-300 font-bold shrink-0 shadow-sm animate-in fade-in">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>Aviso: Tienes {titularesCount} titulares seleccionadas (el máximo reglamentario es 11).</span>
                  </div>
                  <span className="bg-amber-500 text-slate-950 px-2 py-0.5 rounded font-black text-[10px] font-mono shrink-0">
                    {titularesCount} / 11 TITULARES
                  </span>
                </div>
              ) : null}

              <div className="flex-1 min-h-0 overflow-auto rounded-2xl border border-slate-800">
                <table className="w-full text-left text-xs border-collapse min-w-[760px]">
                  <thead>
                    <tr className="bg-slate-950 text-[10px] font-black uppercase text-slate-400 border-b border-slate-800 sticky top-0 z-10">
                      <th className="p-2.5">Dorsal</th>
                      <th className="p-2.5">Jugadora</th>
                      <th className="p-2.5">Posición</th>
                      <th className="p-2.5 text-center text-blue-400">Rol</th>
                      <th className="p-2.5 text-center">Minutos</th>
                      <th className="p-2.5 text-center text-emerald-400">Goles</th>
                      <th className="p-2.5 text-center text-indigo-400">Asist</th>
                      <th className="p-2.5 text-center text-rose-400">Encaj</th>
                      <th className="p-2.5 text-center text-cyan-400">Recup</th>
                      <th className="p-2.5 text-center text-amber-400">Pérdidas</th>
                      <th className="p-2.5 text-center text-yellow-400">Tarjetas (A/R)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-850">
                    {filteredPlayerStats.map((p) => (
                      <tr key={p.playerId} className="hover:bg-slate-850/40 transition-colors">
                        <td className="p-2.5 font-extrabold text-slate-200 font-mono">#{p.dorsal || '-'}</td>
                        <td className="p-2.5 font-bold text-white whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span>{p.nombre} {p.apellidos}</span>
                            {p.isConvocada && (
                              <span className="text-[8px] bg-emerald-500/20 text-emerald-400 px-1 py-0.2 rounded font-black">
                                CONV
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="p-2.5">
                          <div className="flex items-center gap-1">
                            <span className="text-[9px] font-extrabold px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 uppercase whitespace-nowrap">
                              {p.posicionActiva || p.posicion}
                            </span>
                            {p.stats_por_posicion && Object.keys(p.stats_por_posicion).length > 1 && (
                              <span className="text-[8px] font-black px-1.5 py-0.2 rounded-full bg-cyan-950 text-cyan-400 border border-cyan-500/40 whitespace-nowrap">
                                {Object.keys(p.stats_por_posicion).length} pos
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="p-2.5 text-center">
                          <div className="inline-flex rounded-lg border border-slate-800 p-0.5 bg-slate-950">
                            <button
                              type="button"
                              onClick={() => setPlayerRole(p.playerId, 'titular')}
                              className={`px-1.5 py-0.5 rounded text-[9px] font-black cursor-pointer transition-all ${
                                p.titular
                                  ? 'bg-blue-600 text-white shadow-xs'
                                  : 'text-slate-400 hover:text-white'
                              }`}
                              title="Marcar o desmarcar como titular"
                            >
                              TIT
                            </button>
                            <button
                              type="button"
                              onClick={() => setPlayerRole(p.playerId, 'suplente')}
                              className={`px-1.5 py-0.5 rounded text-[9px] font-black cursor-pointer transition-all ${
                                p.suplente
                                  ? 'bg-amber-600 text-white shadow-xs'
                                  : 'text-slate-400 hover:text-white'
                              }`}
                              title="Marcar o desmarcar como suplente"
                            >
                              SUP
                            </button>
                          </div>
                        </td>
                        <td className="p-2.5 text-center">
                          <input
                            type="number"
                            min="0"
                            max="120"
                            value={p.minutos ?? 0}
                            onChange={(e) => {
                              const val = Math.max(0, parseInt(e.target.value) || 0);
                              setPlayerStats(prev => prev.map(s => s.playerId === p.playerId ? { ...s, minutos: val } : s));
                            }}
                            className="w-14 bg-slate-950 text-center font-bold text-white py-1 px-1.5 rounded-lg border border-slate-800 focus:outline-none focus:border-cyan-500 text-xs"
                          />
                        </td>
                        <td className="p-2.5 text-center">
                          <div className="flex items-center justify-center gap-1">
                            <button
                              onClick={() => adjustPlayerStat(p.playerId, 'goles_metidos', -1)}
                              className="w-6 h-6 rounded bg-slate-900 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer font-bold"
                            >
                              -
                            </button>
                            <span className="w-5 text-center font-black text-emerald-400">{p.goles_metidos || 0}</span>
                            <button
                              onClick={() => adjustPlayerStat(p.playerId, 'goles_metidos', 1)}
                              className="w-6 h-6 rounded bg-emerald-600/30 text-emerald-300 hover:bg-emerald-600 hover:text-white flex items-center justify-center cursor-pointer font-bold"
                            >
                              +
                            </button>
                          </div>
                        </td>
                        <td className="p-2.5 text-center">
                          <div className="flex items-center justify-center gap-1">
                            <button
                              onClick={() => adjustPlayerStat(p.playerId, 'asistencias', -1)}
                              className="w-6 h-6 rounded bg-slate-900 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer font-bold"
                            >
                              -
                            </button>
                            <span className="w-5 text-center font-black text-indigo-300">{p.asistencias || 0}</span>
                            <button
                              onClick={() => adjustPlayerStat(p.playerId, 'asistencias', 1)}
                              className="w-6 h-6 rounded bg-indigo-600/30 text-indigo-300 hover:bg-indigo-600 hover:text-white flex items-center justify-center cursor-pointer font-bold"
                            >
                              +
                            </button>
                          </div>
                        </td>
                        <td className="p-2.5 text-center">
                          <div className="flex items-center justify-center gap-1">
                            <button
                              onClick={() => adjustPlayerStat(p.playerId, 'goles_encajados', -1)}
                              className="w-6 h-6 rounded bg-slate-900 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer font-bold"
                            >
                              -
                            </button>
                            <span className="w-5 text-center font-black text-rose-400">{p.goles_encajados || 0}</span>
                            <button
                              onClick={() => adjustPlayerStat(p.playerId, 'goles_encajados', 1)}
                              className="w-6 h-6 rounded bg-rose-600/30 text-rose-300 hover:bg-rose-600 hover:text-white flex items-center justify-center cursor-pointer font-bold"
                            >
                              +
                            </button>
                          </div>
                        </td>
                        <td className="p-2.5 text-center">
                          <div className="flex items-center justify-center gap-1">
                            <button
                              onClick={() => adjustPlayerStat(p.playerId, 'recuperaciones_balon', -1)}
                              className="w-6 h-6 rounded bg-slate-900 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer font-bold"
                            >
                              -
                            </button>
                            <span className="w-5 text-center font-black text-cyan-300">{p.recuperaciones_balon || 0}</span>
                            <button
                              onClick={() => adjustPlayerStat(p.playerId, 'recuperaciones_balon', 1)}
                              className="w-6 h-6 rounded bg-cyan-600/30 text-cyan-200 hover:bg-cyan-600 hover:text-black flex items-center justify-center cursor-pointer font-bold"
                            >
                              +
                            </button>
                          </div>
                        </td>
                        <td className="p-2.5 text-center">
                          <div className="flex items-center justify-center gap-1">
                            <button
                              onClick={() => adjustPlayerStat(p.playerId, 'perdidas_balon', -1)}
                              className="w-6 h-6 rounded bg-slate-900 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer font-bold"
                            >
                              -
                            </button>
                            <span className="w-5 text-center font-black text-amber-300">{p.perdidas_balon || 0}</span>
                            <button
                              onClick={() => adjustPlayerStat(p.playerId, 'perdidas_balon', 1)}
                              className="w-6 h-6 rounded bg-amber-600/30 text-amber-200 hover:bg-amber-600 hover:text-black flex items-center justify-center cursor-pointer font-bold"
                            >
                              +
                            </button>
                          </div>
                        </td>
                        <td className="p-2.5 text-center">
                          <div className="flex items-center justify-center gap-1">
                            <div className="flex items-center gap-0.5 bg-yellow-950/40 px-1 py-0.5 rounded border border-yellow-800/40">
                              <button
                                onClick={() => adjustPlayerStat(p.playerId, 'tarjetas_amarillas', -1)}
                                className="w-4 h-4 rounded text-slate-400 hover:text-white flex items-center justify-center cursor-pointer text-xs"
                              >
                                -
                              </button>
                              <span className="w-3 text-center font-black text-yellow-400 font-mono text-xs">{p.tarjetas_amarillas || 0}🟨</span>
                              <button
                                onClick={() => adjustPlayerStat(p.playerId, 'tarjetas_amarillas', 1)}
                                className="w-4 h-4 rounded text-yellow-400 hover:text-white flex items-center justify-center cursor-pointer text-xs font-bold"
                              >
                                +
                              </button>
                            </div>
                            <span className="text-slate-600">/</span>
                            <div className="flex items-center gap-0.5 bg-red-950/40 px-1 py-0.5 rounded border border-red-800/40">
                              <button
                                onClick={() => adjustPlayerStat(p.playerId, 'tarjetas_rojas', -1)}
                                className="w-4 h-4 rounded text-slate-400 hover:text-white flex items-center justify-center cursor-pointer text-xs"
                              >
                                -
                              </button>
                              <span className="w-3 text-center font-black text-red-500 font-mono text-xs">{p.tarjetas_rojas || 0}🟥</span>
                              <button
                                onClick={() => adjustPlayerStat(p.playerId, 'tarjetas_rojas', 1)}
                                className="w-4 h-4 rounded text-red-500 hover:text-white flex items-center justify-center cursor-pointer text-xs font-bold"
                              >
                                +
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB: VISUALIZAR CAMPO & GESTIÓN DE SUSTITUCIONES */}
          {activeTab === 'campo' && (
            <div className="h-full min-h-0 flex flex-col overflow-y-auto pr-0.5">
              <MatchTacticalPitch
                playerStats={playerStats}
                substitutions={substitutions}
                onExecuteSubstitution={handleExecuteSubstitution}
                onRemoveSubstitution={handleRemoveSubstitution}
                onPositionChange={handlePositionChange}
                onSelectPlayerForStats={(p) => {
                  setSelectedPlayerId(p.playerId);
                  setActiveTab('rapido');
                }}
                chronoSeconds={chronoSeconds}
                currentMinuteStr={chronoDisplay.matchMinuteStr}
              />
            </div>
          )}

          {/* TAB 3: TOTALES DE EQUIPO */}
          {activeTab === 'resumen' && (
            <div className="space-y-3 sm:space-y-4 overflow-y-auto p-1">
              
              {/* Tarjeta de Cronómetro Oficial y Estado de Juego */}
              <div className="bg-gradient-to-r from-slate-950 via-[#071324] to-slate-950 border border-cyan-500/30 p-3.5 sm:p-4 rounded-2xl flex flex-wrap items-center justify-between gap-3 shadow-md">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400 shrink-0">
                    <Timer className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="text-[10px] font-black uppercase tracking-wider text-cyan-400">
                      Cronómetro Oficial del Encuentro
                    </span>
                    <div className="flex items-baseline gap-2">
                      <span className="text-2xl sm:text-3xl font-black text-white font-mono">
                        {chronoDisplay.mainTime}
                      </span>
                      {chronoDisplay.isExtraTime && chronoDisplay.extraTime && (
                        <span className="text-amber-400 font-black text-sm font-mono bg-amber-950/80 px-2 py-0.5 rounded border border-amber-500/50">
                          {chronoDisplay.extraTime}
                        </span>
                      )}
                      <span className="text-xs sm:text-sm font-black text-cyan-300 font-mono bg-slate-900 border border-cyan-500/40 px-2 py-0.5 rounded">
                        Minuto {chronoDisplay.matchMinuteStr}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <div className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800 flex items-center gap-2">
                    <span className={`w-2.5 h-2.5 rounded-full ${
                      isChronoRunning ? 'bg-emerald-400 animate-pulse' : 'bg-slate-600'
                    }`} />
                    <span className="text-xs font-bold text-slate-300">
                      {chronoDisplay.phaseLabel}
                    </span>
                  </div>

                  <Button
                    type="button"
                    onClick={handleTogglePause}
                    size="sm"
                    className="h-8 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer text-xs font-bold flex items-center gap-1.5"
                  >
                    {isChronoRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                    <span>{isChronoRunning ? 'Pausar' : 'Reanudar'}</span>
                  </Button>

                  <Button
                    type="button"
                    onClick={handleRequestReset}
                    size="sm"
                    variant="outline"
                    className="h-8 px-2.5 rounded-xl border-rose-500/40 bg-rose-950/30 hover:bg-rose-900/50 text-rose-300 cursor-pointer text-xs font-bold flex items-center gap-1.5"
                    title={
                      isSecondHalf
                        ? "Reiniciar 2ª parte al minuto 45:00 si se inició por error"
                        : "Reiniciar 1ª parte al minuto 00:00 si se inició por error"
                    }
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-rose-400" />
                    <span>{isSecondHalf ? "Reiniciar 2T (45')" : "Reiniciar 1T (0')"}</span>
                  </Button>
                </div>
              </div>

              {/* Grid de Totales de Equipo */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4">
              
              {/* Marcador Final y Ofensiva */}
              <div className="bg-slate-950/60 border border-slate-850 p-4 rounded-2xl space-y-3">
                <div className="flex items-center justify-between">
                  <h5 className="font-extrabold text-xs text-slate-300 uppercase tracking-wider flex items-center gap-2">
                    <Trophy className="w-4 h-4 text-amber-400" />
                    <span>Marcador y Ofensiva</span>
                  </h5>
                  {(teamTotals.goles_favor > 0 || teamTotals.goles_contra > 0) && (
                    <button
                      type="button"
                      onClick={handleResetAllGoals}
                      className="text-[10px] font-bold text-rose-400 hover:text-white bg-rose-950/60 hover:bg-rose-900 border border-rose-800/80 px-2 py-0.5 rounded-lg cursor-pointer transition-all flex items-center gap-1 shadow-xs"
                      title="Borrar goles y restablecer marcador a 0 - 0"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Restablecer 0 - 0</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  <div className="bg-slate-900/80 p-2.5 rounded-xl border border-slate-800 text-center">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Goles Favor</span>
                    <div className="flex items-center justify-center gap-2">
                      <Button
                        onClick={() => adjustTeamTotal('goles_favor', -1)}
                        variant="outline"
                        size="sm"
                        className="h-7 w-7 p-0 rounded-lg cursor-pointer"
                      >
                        -
                      </Button>
                      <span className="text-2xl font-black text-emerald-400 font-mono">{teamTotals.goles_favor}</span>
                      <Button
                        onClick={() => adjustTeamTotal('goles_favor', 1)}
                        size="sm"
                        className="h-7 w-7 p-0 rounded-lg bg-emerald-600 hover:bg-emerald-500 cursor-pointer"
                      >
                        +
                      </Button>
                    </div>
                  </div>

                  <div className="bg-slate-900/80 p-2.5 rounded-xl border border-slate-800 text-center">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Asistencias</span>
                    <div className="flex items-center justify-center gap-2">
                      <Button
                        onClick={() => adjustTeamTotal('asistencias', -1)}
                        variant="outline"
                        size="sm"
                        className="h-7 w-7 p-0 rounded-lg cursor-pointer"
                      >
                        -
                      </Button>
                      <span className="text-2xl font-black text-indigo-300 font-mono">{teamTotals.asistencias || 0}</span>
                      <Button
                        onClick={() => adjustTeamTotal('asistencias', 1)}
                        size="sm"
                        className="h-7 w-7 p-0 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                      >
                        +
                      </Button>
                    </div>
                  </div>

                  <div className="bg-slate-900/80 p-2.5 rounded-xl border border-slate-800 text-center">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Goles Contra</span>
                    <div className="flex items-center justify-center gap-2">
                      <Button
                        onClick={() => adjustTeamTotal('goles_contra', -1)}
                        variant="outline"
                        size="sm"
                        className="h-7 w-7 p-0 rounded-lg cursor-pointer"
                      >
                        -
                      </Button>
                      <span className="text-2xl font-black text-rose-400 font-mono">{teamTotals.goles_contra}</span>
                      <Button
                        onClick={() => adjustTeamTotal('goles_contra', 1)}
                        size="sm"
                        className="h-7 w-7 p-0 rounded-lg bg-rose-600 hover:bg-rose-500 cursor-pointer"
                      >
                        +
                      </Button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Saques de Esquina */}
              <div className="bg-slate-950/60 border border-slate-850 p-4 rounded-2xl space-y-3">
                <h5 className="font-extrabold text-xs text-slate-300 uppercase tracking-wider flex items-center gap-2">
                  <Flag className="w-4 h-4 text-sky-400" />
                  <span>Córners del Encuentro</span>
                </h5>

                <div className="grid grid-cols-2 gap-3">
                  <div className="bg-slate-900/80 p-3 rounded-xl border border-slate-800 text-center">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Córners a Favor</span>
                    <div className="flex items-center justify-center gap-2.5">
                      <Button
                        onClick={() => adjustTeamTotal('corners_favor', -1)}
                        variant="outline"
                        size="sm"
                        className="h-8 w-8 p-0 rounded-lg cursor-pointer"
                      >
                        -
                      </Button>
                      <span className="text-2xl font-black text-sky-400 font-mono">{teamTotals.corners_favor}</span>
                      <Button
                        onClick={() => adjustTeamTotal('corners_favor', 1)}
                        size="sm"
                        className="h-8 w-8 p-0 rounded-lg bg-sky-600 hover:bg-sky-500 cursor-pointer"
                      >
                        +
                      </Button>
                    </div>
                  </div>

                  <div className="bg-slate-900/80 p-3 rounded-xl border border-slate-800 text-center">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Córners en Contra</span>
                    <div className="flex items-center justify-center gap-2.5">
                      <Button
                        onClick={() => adjustTeamTotal('corners_contra', -1)}
                        variant="outline"
                        size="sm"
                        className="h-8 w-8 p-0 rounded-lg cursor-pointer"
                      >
                        -
                      </Button>
                      <span className="text-2xl font-black text-rose-400 font-mono">{teamTotals.corners_contra}</span>
                      <Button
                        onClick={() => adjustTeamTotal('corners_contra', 1)}
                        size="sm"
                        className="h-8 w-8 p-0 rounded-lg bg-rose-600 hover:bg-rose-500 cursor-pointer"
                      >
                        +
                      </Button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Faltas */}
              <div className="bg-slate-950/60 border border-slate-850 p-4 rounded-2xl space-y-3">
                <h5 className="font-extrabold text-xs text-slate-300 uppercase tracking-wider flex items-center gap-2">
                  <Shield className="w-4 h-4 text-purple-400" />
                  <span>Faltas</span>
                </h5>

                <div className="grid grid-cols-2 gap-3">
                  <div className="bg-slate-900/80 p-3 rounded-xl border border-slate-800 text-center">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Faltas a Favor</span>
                    <div className="flex items-center justify-center gap-2.5">
                      <Button
                        onClick={() => adjustTeamTotal('faltas_favor', -1)}
                        variant="outline"
                        size="sm"
                        className="h-8 w-8 p-0 rounded-lg cursor-pointer"
                      >
                        -
                      </Button>
                      <span className="text-2xl font-black text-purple-400 font-mono">{teamTotals.faltas_favor}</span>
                      <Button
                        onClick={() => adjustTeamTotal('faltas_favor', 1)}
                        size="sm"
                        className="h-8 w-8 p-0 rounded-lg bg-purple-600 hover:bg-purple-500 cursor-pointer"
                      >
                        +
                      </Button>
                    </div>
                  </div>

                  <div className="bg-slate-900/80 p-3 rounded-xl border border-slate-800 text-center">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Faltas en Contra</span>
                    <div className="flex items-center justify-center gap-2.5">
                      <Button
                        onClick={() => adjustTeamTotal('faltas_contra', -1)}
                        variant="outline"
                        size="sm"
                        className="h-8 w-8 p-0 rounded-lg cursor-pointer"
                      >
                        -
                      </Button>
                      <span className="text-2xl font-black text-amber-400 font-mono">{teamTotals.faltas_contra}</span>
                      <Button
                        onClick={() => adjustTeamTotal('faltas_contra', 1)}
                        size="sm"
                        className="h-8 w-8 p-0 rounded-lg bg-amber-600 hover:bg-amber-500 cursor-pointer"
                      >
                        +
                      </Button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Balones */}
              <div className="bg-slate-950/60 border border-slate-850 p-4 rounded-2xl space-y-3">
                <h5 className="font-extrabold text-xs text-slate-300 uppercase tracking-wider flex items-center gap-2">
                  <Zap className="w-4 h-4 text-cyan-400" />
                  <span>Posesión y Balones</span>
                </h5>

                <div className="grid grid-cols-2 gap-3">
                  <div className="bg-slate-900/80 p-3 rounded-xl border border-slate-800 text-center">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Recuperaciones</span>
                    <div className="flex items-center justify-center gap-2.5">
                      <Button
                        onClick={() => adjustTeamTotal('recuperaciones_balon', -1)}
                        variant="outline"
                        size="sm"
                        className="h-8 w-8 p-0 rounded-lg cursor-pointer"
                      >
                        -
                      </Button>
                      <span className="text-2xl font-black text-cyan-300 font-mono">{teamTotals.recuperaciones_balon}</span>
                      <Button
                        onClick={() => adjustTeamTotal('recuperaciones_balon', 1)}
                        size="sm"
                        className="h-8 w-8 p-0 rounded-lg bg-cyan-600 hover:bg-cyan-500 cursor-pointer"
                      >
                        +
                      </Button>
                    </div>
                  </div>

                  <div className="bg-slate-900/80 p-3 rounded-xl border border-slate-800 text-center">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block mb-1">Pérdidas</span>
                    <div className="flex items-center justify-center gap-2.5">
                      <Button
                        onClick={() => adjustTeamTotal('perdidas_balon', -1)}
                        variant="outline"
                        size="sm"
                        className="h-8 w-8 p-0 rounded-lg cursor-pointer"
                      >
                        -
                      </Button>
                      <span className="text-2xl font-black text-amber-300 font-mono">{teamTotals.perdidas_balon}</span>
                      <Button
                        onClick={() => adjustTeamTotal('perdidas_balon', 1)}
                        size="sm"
                        className="h-8 w-8 p-0 rounded-lg bg-amber-600 hover:bg-amber-500 cursor-pointer"
                      >
                        +
                      </Button>
                    </div>
                  </div>
                </div>
              </div>

              </div>

              {/* Resumen de Sustituciones Realizadas */}
              <div className="bg-slate-950/60 border border-slate-850 p-4 rounded-2xl space-y-3">
                <div className="flex items-center justify-between">
                  <h5 className="font-extrabold text-xs text-slate-300 uppercase tracking-wider flex items-center gap-2">
                    <ArrowRightLeft className="w-4 h-4 text-emerald-400" />
                    <span>Sustituciones Realizadas ({substitutions.length})</span>
                  </h5>
                  <button
                    type="button"
                    onClick={() => setActiveTab('campo')}
                    className="text-xs font-black text-emerald-400 hover:text-emerald-300 flex items-center gap-1 cursor-pointer bg-emerald-950/80 px-2.5 py-1 rounded-lg border border-emerald-500/40"
                  >
                    <Compass className="w-3.5 h-3.5" />
                    <span>Abrir en Pizarra Táctica</span>
                  </button>
                </div>

                {substitutions.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {substitutions.map((sub) => (
                      <div key={sub.id} className="bg-slate-900/80 border border-slate-800 p-2.5 rounded-xl text-xs flex flex-col gap-1">
                        <div className="flex items-center justify-between text-[10px] font-mono font-bold text-cyan-400">
                          <span>Minuto {sub.minutoStr || `${sub.minuto}'`}</span>
                          <span className="text-emerald-400 font-sans">➜ {sub.posicionEntra}</span>
                        </div>
                        <div className="text-rose-300 font-medium">
                          Sale: <strong>#{sub.saleDorsal} {sub.saleNombre}</strong> ({sub.salePosicion})
                        </div>
                        <div className="text-emerald-300 font-medium">
                          Entra: <strong>#{sub.entraDorsal} {sub.entraNombre}</strong>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 italic py-1">
                    No se han registrado sustituciones en este partido. Puedes realizarlas desde la pestaña <strong className="text-emerald-400 cursor-pointer hover:underline" onClick={() => setActiveTab('campo')}>Visualizar Campo</strong>.
                  </p>
                )}
              </div>

              {/* Registro Completo de Eventos e Incidencias del Partido */}
              <div className="bg-slate-950/60 border border-slate-850 p-4 rounded-2xl space-y-3">
                <div className="flex items-center justify-between">
                  <h5 className="font-extrabold text-xs text-slate-300 uppercase tracking-wider flex items-center gap-2">
                    <Clock className="w-4 h-4 text-cyan-400" />
                    <span>Línea Temporal de Eventos Registrados ({eventLogs.length})</span>
                  </h5>
                  <span className="text-[10px] text-slate-500 font-mono">
                    Orden cronológico inverso
                  </span>
                </div>

                {eventLogs.length > 0 ? (
                  <div className="max-h-48 overflow-y-auto divide-y divide-slate-850/60 pr-1">
                    {eventLogs.map((log) => (
                      <div key={log.id} className="py-1.5 flex items-center justify-between text-xs gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="px-1.5 py-0.5 rounded bg-cyan-950 border border-cyan-500/30 text-cyan-300 font-mono font-black text-[10px] shrink-0">
                            {log.time}
                          </span>
                          <span className="text-slate-200 truncate">{log.text}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 italic py-2">
                    Aún no se han registrado eventos o incidencias durante el partido.
                  </p>
                )}
              </div>

            </div>
          )}

        </div>

        {/* FOOTER ACTIONS */}
        <div className="bg-slate-950 border-t border-slate-800 px-4 py-3 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <div className="flex items-center gap-3">
            <Button
              type="button"
              onClick={() => setShowFullResetConfirm(true)}
              variant="outline"
              className="text-xs font-bold border-rose-500/50 hover:border-rose-400 bg-rose-950/40 hover:bg-rose-900/60 text-rose-300 rounded-xl h-9.5 px-3.5 cursor-pointer flex items-center gap-1.5 transition-all shadow-sm"
              title="Restablecer todo el partido a cero (cronómetro 00:00, marcador 0 - 0, eventos, estadísticas y cambios a 0) para volver a empezar"
            >
              <RotateCcw className="w-3.5 h-3.5 text-rose-400" />
              <span>Reiniciar Partido a 0</span>
            </Button>

            <div className="hidden sm:flex items-center gap-2 text-[11px] text-slate-400">
              <span className="w-2 h-2 rounded-full bg-cyan-400 animate-pulse" />
              <span>Los datos se vuelcan directamente en el informe del partido y en <strong>Estadísticas</strong>.</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              className="text-xs font-bold border-slate-800 text-slate-400 hover:bg-slate-800 rounded-xl h-9.5 px-3.5 cursor-pointer"
            >
              Cancelar
            </Button>

            <Button
              type="button"
              onClick={handleSaveAndSync}
              className="text-xs font-black uppercase bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-black rounded-xl h-9.5 px-4 shadow-lg shadow-cyan-950/40 gap-2 cursor-pointer transition-all"
            >
              <Save className="w-4 h-4" />
              <span>Guardar y Volcar en Estadísticas</span>
            </Button>
          </div>
        </div>

      </div>

      {/* Modal de confirmación para reiniciar cronómetro (contextual 1T / 2T) */}
      <ConfirmModal
        isOpen={showResetConfirm}
        title={isSecondHalf ? "¿Reiniciar 2ª Parte al minuto 45'?" : "¿Reiniciar 1ª Parte al minuto 0'?"}
        message={
          isSecondHalf
            ? "¿Seguro que deseas reiniciar la 2ª parte? El cronómetro volverá al minuto 45:00 y quedará pausado. Es ideal si se pulsó 'Inicio 2T' por error antes del comienzo real del segundo tiempo."
            : "¿Seguro que deseas reiniciar la 1ª parte? El cronómetro volverá a 00:00 y el estado a Pre-Partido (0'). Es ideal si se pulsó el botón de inicio sin querer antes de que comience el partido."
        }
        confirmText={isSecondHalf ? "Sí, reiniciar a 45:00" : "Sí, reiniciar a 00:00"}
        cancelText="Cancelar"
        variant="warning"
        onConfirm={() => executeResetChrono(isSecondHalf ? '2t' : '1t')}
        onClose={() => setShowResetConfirm(false)}
      />

      {/* Modal de confirmación para reiniciar TODO el partido a cero */}
      <ConfirmModal
        isOpen={showFullResetConfirm}
        title="¿Reiniciar partido y estadísticas a 0?"
        message="Esta acción restablecerá el cronómetro a 00:00 (Pre-partido), el marcador a 0 - 0, y pondrá a cero todos los minutos, goles, asistencias, tarjetas, eventos y cambios de todas las jugadoras para poder volver a empezar el encuentro desde cero."
        confirmText="Sí, reiniciar todo a 0"
        cancelText="Cancelar"
        variant="danger"
        onConfirm={executeResetMatchToZero}
        onClose={() => setShowFullResetConfirm(false)}
      />
    </div>
  );
}
