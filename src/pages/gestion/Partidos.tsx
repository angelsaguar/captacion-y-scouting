import React, { useState, useEffect, useMemo } from 'react';
import { signInWithPopup } from 'firebase/auth';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { auth, googleProvider } from '@/lib/firebase';
import { useAuthStore } from '@/store/useAuthStore';
import { canDeleteRecords, DENY_DELETE_TOOLTIP } from '@/lib/permissions';
import {
  deleteTeamMatchFromFirestore,
  ensurePreSyncMatchSafetyBackup,
  fetchTeamMatchesFromFirestore,
  findMatchesNeedingCloudSync,
  getDeletedMatchIdsForTeam,
  isFirebaseAuthReady,
  mergeMatchRecords,
  removeDeletedMatchTombstone,
  sanitizeFirestoreId,
  subscribeToTeamMatchesFromFirestore,
  upsertMatchPlansToFirestore,
  upsertTeamMatchesToFirestore
} from '@/lib/firestoreMatches';
import { CLUB_TEAMS } from '@/types';
import { getCategoryMatchDuration } from '@/lib/matchDuration';
import {
  ensureScoutingPlayersHydrated,
  getScoutingLocalPlayers,
  SCOUTING_PLAYERS_UPDATED_EVENT,
  upsertScoutingLocalPlayer,
} from '@/lib/scoutingPlayersStore';
import UDLaPovedaLogo from '@/components/layout/UDLaPovedaLogo';
import { 
  Trophy, 
  Plus, 
  Trash2, 
  CalendarDays, 
  MapPin, 
  ClipboardList, 
  AlertTriangle, 
  AlertCircle,
  Gavel,
  FileCheck,
  UserCheck,
  Clock,
  Award,
  ArrowUpDown,
  MessageSquare,
  Users,
  CheckSquare,
  Square,
  Copy,
  Send,
  ExternalLink,
  Search,
  Filter,
  Shirt,
  FileText,
  Check,
  Save,
  Download,
  Sparkles,
  Share2,
  FileDown,
  Image as ImageIcon,
  Printer,
  Pencil,
  Presentation,
  Target,
  ShieldCheck,
  Zap,
  Activity,
  User,
  Flame,
  CheckCircle2,
  MessageSquareQuote,
  Star,
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import html2canvas from 'html2canvas';
import { toPng } from 'html-to-image';
import jsPDF from 'jspdf';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { generateLocalTacticalAdvice, getTacticalAdvice } from '@/lib/tacticalAdvisor';
import MatchStatsModal from '@/components/partidos/MatchStatsModal';
import MatchdayPosterModal from '@/components/partidos/MatchdayPosterModal';
import GroupStandingsModal from '@/components/partidos/GroupStandingsModal';
import MatchPostFeedbackModal, { MatchPostFeedback } from '@/components/partidos/MatchPostFeedbackModal';
import { cleanPhotoUrl, isPlayerMatch, normalizePlayerNameKey } from '@/lib/utils';
import { JUGADORAS_ADJUNTAS } from '@/data/jugadorasData';
import RivalBadge from '@/components/partidos/RivalBadge';
import RivalCrestsManagerModal from '@/components/partidos/RivalCrestsManagerModal';
import { Shield, Upload, Globe } from 'lucide-react';
import { RIVAL_TEAMS } from '@/data/rivalStatsData';
import {
  getTeamCompetitionConfig,
  getTeamRivals,
  hydrateCompetitionMatchesFromIndexedDb,
  COMPETITION_UPDATED_EVENT,
} from '@/lib/teamCompetitions';
import { ensureTeamCompetitionMatchesLoaded } from '@/lib/rffmPlayerStatsStore';
import TeamCompetitionManagerModal from '@/components/competitions/TeamCompetitionManagerModal';
import {
  formatMatchDateDisplay,
  reconcileOfficialLeagueMatchesFromCalendar,
  resolveAppDisplayJornada,
  resolveOfficialMatchScore,
  type RffmMatchMeta,
} from '@/lib/rffmTeamMatchesImporter';
import { 
  getPlayerActaStats, 
  getRivalActaStats, 
  ACTAS_DATA_UPDATED, 
  getTeamActasData 
} from '@/lib/actasArbitrales';

interface MatchPlayerStat {
  playerId: string;
  nombre: string;
  apellidos: string;
  dorsal: string;
  posicion: string;
  posicionActiva?: string;
  stats_por_posicion?: Record<string, any>;
  titular: boolean;
  suplente: boolean;
  minutos: number;
  tarjetas_amarillas: number;
  tarjetas_rojas: number;
  goles_metidos: number;
  goles_encajados: number;
  asistencias?: number;
  perdidas_balon?: number;
  recuperaciones_balon?: number;
  corners_favor?: number;
  corners_contra?: number;
  faltas_favor?: number;
  faltas_contra?: number;
}

interface Substitution {
  saleId: string;
  entraId: string;
  minuto: number;
}

interface Match {
  id: string;
  rival: string;
  fecha: string;
  hora: string;
  tipo: 'Local' | 'Visitante';
  competicion: 'Liga' | 'Copa' | 'Amistoso';
  estado: 'Programado' | 'Finalizado';
  goles_favor?: number;
  goles_contra?: number;
  acta?: string;
  feedback_post_partido?: MatchPostFeedback;
  convocatoria?: string[];
  hora_citacion?: string;
  lugar?: string;
  equipacion?: string;
  observaciones?: string;
  mensaje_motivacional?: string;
  _updatedAtMs?: number;
  estadisticas?: {
    jugadoras_stats?: MatchPlayerStat[];
    cambios?: Substitution[];
    convocatoria?: string[];
    hora_citacion?: string;
    lugar?: string;
    equipacion?: string;
    observaciones?: string;
    mensaje_motivacional?: string;
    feedback_post_partido?: MatchPostFeedback;
    totales_equipo?: any;
    cronometro?: any;
    has_live_stats?: boolean;
    rffm_meta?: Partial<RffmMatchMeta>;
  };
}

const MOTIVATIONAL_PHRASES = [
  "¡VAMOS GESTIÓN GLOBAL DE EQUIPO! ¡A POR LA VICTORIA!",
  "¡Orgullo, pasión y corazón en cada balón!",
  "¡Unidas y fuertes, hoy luchamos por nuestro escudo!",
  "¡La fuerza del equipo está en cada una de vosotras!",
  "¡Humildad en el trabajo, grandeza en el campo!",
  "¡Hoy salimos a darlo todo por el Club!",
  "¡Confianza, entrega y victoria! ¡A por todas!",
  "¡No jugamos solas, jugamos por el club y la afición!",
  "¡Con garra, ilusión y alma hasta el último segundo!",
  "¡Juntas somos imparables! ¡A ganar!"
];

export const calculateDefaultCitacionHora = (matchHora: string): string => {
  if (!matchHora) return '';
  const cleanHora = matchHora.replace(' h', '').trim();
  const [h, m] = cleanHora.split(':').map(Number);
  if (!isNaN(h)) {
    const totalMatchMins = h * 60 + (isNaN(m) ? 0 : m);
    let citMins = totalMatchMins - 75; // 1 hora y 15 minutos (75 min) antes del inicio
    if (citMins < 0) citMins += 1440;
    const citH = Math.floor(citMins / 60);
    const citM = citMins % 60;
    return `${String(citH).padStart(2, '0')}:${String(citM).padStart(2, '0')} h (1h 15m antes)`;
  }
  return '1h 15m antes del encuentro';
};

function OfficialTeamCrest({
  crestUrl,
  teamName,
}: {
  crestUrl?: string;
  teamName: string;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const cleanUrl = String(crestUrl || '').trim();

  useEffect(() => {
    setImgFailed(false);
  }, [cleanUrl]);

  if (cleanUrl && !imgFailed) {
    return (
      <div className="w-11 h-11 p-1 rounded-xl bg-white/95 flex items-center justify-center shadow-lg border border-slate-700/60 overflow-hidden shrink-0">
        <img
          src={cleanUrl}
          alt={`Escudo ${teamName}`}
          className="w-full h-full object-contain"
          loading="lazy"
          onError={() => setImgFailed(true)}
        />
      </div>
    );
  }

  return <RivalBadge rivalName={teamName} size="md" />;
}

function ClubMatchCrest({
  crestUrl,
  alt = 'Escudo Club',
}: {
  crestUrl?: string;
  alt?: string;
}) {
  const [failed, setFailed] = useState(false);
  const cleanUrl = String(crestUrl || '').trim();

  useEffect(() => {
    setFailed(false);
  }, [cleanUrl]);

  if (cleanUrl && !failed) {
    return (
      <img
        src={cleanUrl}
        alt={alt}
        className="w-full h-full object-contain"
        onError={() => setFailed(true)}
      />
    );
  }

  return <UDLaPovedaLogo className="w-full h-full" />;
}

function MatchScoreCenter({
  hasScore,
  homeGoals,
  awayGoals,
  isPendingBadge = false,
  emptyLabel = 'VS',
  venueLabel,
}: {
  hasScore: boolean;
  homeGoals: number;
  awayGoals: number;
  isPendingBadge?: boolean;
  emptyLabel?: string;
  venueLabel: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center w-1/3 text-center">
      {hasScore ? (
        <div className="flex flex-col items-center gap-1">
          <div className="flex items-center gap-3">
            <span className="text-2xl md:text-3xl font-black text-white bg-slate-950/80 border border-slate-750 px-3 py-1 rounded-xl shadow-inner">
              {homeGoals}
            </span>
            <span className="text-slate-400 font-black text-lg">-</span>
            <span className="text-2xl md:text-3xl font-black text-white bg-slate-950/80 border border-slate-750 px-3 py-1 rounded-xl shadow-inner">
              {awayGoals}
            </span>
          </div>
          {isPendingBadge && (
            <span className="text-[9px] font-black uppercase tracking-wider text-cyan-300 bg-cyan-950/80 border border-cyan-500/30 px-2 py-0.5 rounded-full">
              Marcador Registrado
            </span>
          )}
        </div>
      ) : (
        <div className="text-xs text-white font-black bg-slate-950 px-3.5 py-1.5 rounded-full uppercase tracking-wider border border-slate-750 shadow-sm">
          {emptyLabel}
        </div>
      )}
      <span className="text-[10px] text-slate-200 font-bold uppercase tracking-wider mt-2 flex items-center justify-center gap-1">
        <MapPin className="w-3 h-3 text-red-400 shrink-0" />
        <span className="line-clamp-1">{venueLabel}</span>
      </span>
    </div>
  );
}

export default function Partidos() {
  const { user } = useAuthStore();
  const canDelete = canDeleteRecords(user);
  const [selectedTeam, setSelectedTeam] = useState<string>(CLUB_TEAMS[0]);
  const isFemaleTeam = selectedTeam.trim().toUpperCase() === 'SENIOR FEMENINO' || selectedTeam.toUpperCase().includes('FEMENIN');
  const isInfantilB = selectedTeam.trim().toUpperCase() === 'INFANTIL B' || 
                      selectedTeam.toUpperCase().includes('INFANTIL B') ||
                      selectedTeam.toUpperCase().includes("INFANTIL 'B'") ||
                      selectedTeam.toUpperCase().includes('INFANTIL-B');
  const playerNoun = isFemaleTeam ? 'jugadora' : 'jugador';
  const playerNounPlural = isFemaleTeam ? 'jugadoras' : 'jugadores';
  const playerNounUpper = isFemaleTeam ? 'JUGADORA' : 'JUGADOR';
  const playerNounPluralUpper = isFemaleTeam ? 'JUGADORAS' : 'JUGADORES';
  const convocadoNoun = isFemaleTeam ? 'convocada' : 'convocado';
  const convocadosNoun = isFemaleTeam ? 'convocadas' : 'convocados';
  const convocadoNounUpper = isFemaleTeam ? 'CONVOCADA' : 'CONVOCADO';
  const convocadosNounUpper = isFemaleTeam ? 'CONVOCADAS' : 'CONVOCADOS';
  const matchDuration = getCategoryMatchDuration(selectedTeam);
  const [matches, setMatches] = useState<Match[]>([]);
  const [players, setPlayers] = useState<any[]>([]);
  const [cloudReady, setCloudReady] = useState<boolean>(() => isFirebaseAuthReady());
  const [cloudSyncing, setCloudSyncing] = useState<boolean>(false);
  const [cloudReloadNonce, setCloudReloadNonce] = useState<number>(0);
  const [showAddForm, setShowAddForm] = useState(false);
  const [showActaModal, setShowActaModal] = useState<Match | null>(null);
  const [editingMatch, setEditingMatch] = useState<Match | null>(null);
  const [deletingMatch, setDeletingMatch] = useState<Match | null>(null);

  // Competition & URLs manager modal
  const [showCompModal, setShowCompModal] = useState(false);
  const [compVersion, setCompVersion] = useState(0);
  const [showPreAppOfficialRounds, setShowPreAppOfficialRounds] = useState(false);

  useEffect(() => {
    const handleCompUpdated = () => setCompVersion(v => v + 1);
    const handleFbAuthReady = () => {
      setCloudReady(isFirebaseAuthReady());
      setCloudReloadNonce(n => n + 1);
    };
    const handleGlobalMatchesUpdated = (e: any) => {
      if (e?.detail?.team === 'ALL') {
        setCloudReloadNonce(n => n + 1);
      }
    };
    const handleScoutingPlayersUpdated = () => {
      const scList = getScoutingLocalPlayers();
      setPlayers(prev =>
        prev.map(p => {
          const scPlayer = scList.find(
            sp =>
              isPlayerMatch(sp, p) ||
              normalizePlayerNameKey(sp.nombre, sp.apellidos) === normalizePlayerNameKey(p.nombre, p.apellidos)
          );
          if (!scPlayer) return p;
          return {
            ...p,
            foto_url: scPlayer.foto_url ? cleanPhotoUrl(scPlayer.foto_url) : cleanPhotoUrl(p.foto_url),
            dorsal: p.dorsal || scPlayer.dorsal || '',
            apodo: scPlayer.apodo !== undefined ? scPlayer.apodo : p.apodo,
            posicion: p.posicion && p.posicion !== 'Jugadora' ? p.posicion : (scPlayer.posicion || p.posicion),
          };
        })
      );
    };
    window.addEventListener(COMPETITION_UPDATED_EVENT, handleCompUpdated);
    window.addEventListener('lapoveda_firebase_auth_ready', handleFbAuthReady);
    window.addEventListener('lapoveda_matches_updated', handleGlobalMatchesUpdated);
    window.addEventListener(SCOUTING_PLAYERS_UPDATED_EVENT, handleScoutingPlayersUpdated);
    window.addEventListener('player-updated', handleScoutingPlayersUpdated);
    return () => {
      window.removeEventListener(COMPETITION_UPDATED_EVENT, handleCompUpdated);
      window.removeEventListener('lapoveda_firebase_auth_ready', handleFbAuthReady);
      window.removeEventListener('lapoveda_matches_updated', handleGlobalMatchesUpdated);
      window.removeEventListener(SCOUTING_PLAYERS_UPDATED_EVENT, handleScoutingPlayersUpdated);
      window.removeEventListener('player-updated', handleScoutingPlayersUpdated);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void hydrateCompetitionMatchesFromIndexedDb()
      .then(() => {
        if (cancelled) return false;
        return ensureTeamCompetitionMatchesLoaded(selectedTeam);
      })
      .then(() => {
        if (!cancelled) {
          setCompVersion(v => v + 1);
        }
      })
      .catch(() => false);
    return () => {
      cancelled = true;
    };
  }, [selectedTeam]);

  const currentConfig = useMemo(() => getTeamCompetitionConfig(selectedTeam), [selectedTeam, compVersion]);
  const currentRivals = useMemo(() => getTeamRivals(selectedTeam), [selectedTeam, compVersion]);
  
  // Interactive statistics editor inside closure modal
  const [matchPlayerStats, setMatchPlayerStats] = useState<MatchPlayerStat[]>([]);
  const [substitutions, setSubstitutions] = useState<Substitution[]>([]);
  const [newSub, setNewSub] = useState({ saleId: '', entraId: '', minuto: matchDuration.halfMinutes });

  // New match form state
  const [formData, setFormData] = useState({
    rival: '',
    fecha: new Date().toISOString().split('T')[0],
    hora: '10:00',
    hora_citacion: calculateDefaultCitacionHora('10:00'),
    tipo: 'Local' as 'Local' | 'Visitante',
    competicion: 'Liga' as 'Liga' | 'Copa' | 'Amistoso',
    estado: 'Programado' as 'Programado' | 'Finalizado',
    lugar: '',
    equipacion: '1ª Equipación Oficial (Azul Marino, Blanco, Azul Turquesa) + Chándal',
    goles_favor: 0,
    goles_contra: 0,
    acta: '',
    feedback_resumen: '',
    feedback_valoracion: 'Muy Positivo' as MatchPostFeedback['valoracion_general'],
    feedback_puntos_semana: '',
    feedback_mensaje_vestuario: ''
  });

  // Post-match feedback modal state
  const [showFeedbackModalMatch, setShowFeedbackModalMatch] = useState<Match | null>(null);

  // Convocatoria & Corporate WhatsApp Modal state
  const [showConvocatoriaModal, setShowConvocatoriaModal] = useState<Match | null>(null);
  const [showMatchdayPosterModal, setShowMatchdayPosterModal] = useState<Match | null>(null);
  const [showStatsTrackerModal, setShowStatsTrackerModal] = useState<Match | null>(null);
  const [activeConvocatoriaTab, setActiveConvocatoriaTab] = useState<'fifa' | 'hoja' | 'editor' | 'whatsapp'>('fifa');
  const [selectedConvocadas, setSelectedConvocadas] = useState<string[]>([]);
  const [citacionHora, setCitacionHora] = useState<string>('');
  const [citacionLugar, setCitacionLugar] = useState<string>('');
  const [citacionEquipacion, setCitacionEquipacion] = useState<string>('');
  const [citacionNotas, setCitacionNotas] = useState<string>('');
  const [citacionMensajeMotivacional, setCitacionMensajeMotivacional] = useState<string>('');
  const [whatsappMsgText, setWhatsappMsgText] = useState<string>('');
  const [searchPlayerQuery, setSearchPlayerQuery] = useState<string>('');
  const [filterPosition, setFilterPosition] = useState<string>('TODAS');
  const [filterDiscipline, setFilterDiscipline] = useState<'TODOS' | 'DISPONIBLES' | 'SANCIONADOS'>('TODOS');
  const [isMsgCustomEdited, setIsMsgCustomEdited] = useState<boolean>(false);
  const [editingPlayerApodoId, setEditingPlayerApodoId] = useState<string | null>(null);
  const [tempApodoText, setTempApodoText] = useState<string>('');

  // Sanctions and federative discipline management state
  const [teamSanctions, setTeamSanctions] = useState<Record<string, { partidos: number; motivo: string; amarillasManuales?: number }>>({});
  const [sanctionModalPlayer, setSanctionModalPlayer] = useState<any | null>(null);
  const [sanctionModalPartidos, setSanctionModalPartidos] = useState<number>(0);
  const [sanctionModalMotivo, setSanctionModalMotivo] = useState<string>('Acumulación de 5 tarjetas amarillas (Ciclo RFFM)');
  const [sanctionModalAmarillas, setSanctionModalAmarillas] = useState<number>(0);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(`team_sanctions_${selectedTeam}`);
      if (raw) {
        setTeamSanctions(JSON.parse(raw));
      } else {
        setTeamSanctions({});
      }
    } catch {
      setTeamSanctions({});
    }
  }, [selectedTeam]);

  const handleSaveSanction = (playerId: string, partidos: number, motivo: string, amarillas?: number) => {
    const updated = {
      ...teamSanctions,
      [playerId]: {
        partidos,
        motivo,
        amarillasManuales: amarillas
      }
    };
    setTeamSanctions(updated);
    localStorage.setItem(`team_sanctions_${selectedTeam}`, JSON.stringify(updated));
    setSanctionModalPlayer(null);
    toast.success(partidos > 0 ? `Sanción de ${partidos} partido/s guardada.` : 'Sanción actualizada / Jugador disponible.');
  };

  const handleSavePlayerApodo = async (playerId: string, newApodo: string) => {
    const trimmed = newApodo.trim();
    const updated = players.map(p => p.id === playerId ? { ...p, apodo: trimmed } : p);
    setPlayers(updated);
    setEditingPlayerApodoId(null);

    try {
      const rosterKey = `team_roster_${selectedTeam}`;
      localStorage.setItem(rosterKey, JSON.stringify(updated));

      await ensureScoutingPlayersHydrated().catch(() => []);
      const scList = getScoutingLocalPlayers();
      const targetMeta = updated.find(u => u.id === playerId);
      const matchedSc = scList.find(sp =>
        sp.id === playerId ||
        (targetMeta && normalizePlayerNameKey(sp.nombre, sp.apellidos) === normalizePlayerNameKey(targetMeta.nombre || '', targetMeta.apellidos || ''))
      );
      if (matchedSc) {
        await upsertScoutingLocalPlayer({ ...matchedSc, apodo: trimmed }).catch(() => {});
      }

      if (playerId && !playerId.startsWith('mock-') && playerId.length > 20) {
        await supabase.from('players').update({ apodo: trimmed || null }).eq('id', playerId);
      }
      toast.success('Apodo actualizado para el cartel de convocatoria');
    } catch (err) {
      console.warn('Error saving apodo:', err);
    }
  };

  const [actasVersion, setActasVersion] = useState(0);

  useEffect(() => {
    const handleActasUpdated = () => setActasVersion(v => v + 1);
    window.addEventListener(ACTAS_DATA_UPDATED, handleActasUpdated);
    return () => window.removeEventListener(ACTAS_DATA_UPDATED, handleActasUpdated);
  }, []);

  // Comprehensive calculation of player League statistics & disciplinary status
  const playerLeagueStatsMap = useMemo(() => {
    const map: Record<string, {
      amarillas: number;
      rojas: number;
      minutosLiga: number;
      convocatorias: number;
      titularidades: number;
      suplencias: number;
      goles: number;
      estaSancionado: boolean;
      partidosSancion: number;
      motivoSancion: string;
      esApercibido: boolean;
    }> = {};

    // 1. Gather all league matches for this team
    const leagueMatches = matches.filter(m => (m.competicion || '').toLowerCase() === 'liga');
    let allStoredMatches: any[] = [];
    try {
      const raw = localStorage.getItem(`team_matches_${selectedTeam}`);
      if (raw) allStoredMatches = JSON.parse(raw);
    } catch {}

    const sourceMatches = leagueMatches.length > 0 ? leagueMatches : allStoredMatches.filter((m: any) => (m.competicion || '').toLowerCase() === 'liga' || !m.competicion);

    // 2. Custom coach sanctions
    let customSanctions: Record<string, { partidos?: number; motivo?: string; amarillasManuales?: number }> = { ...teamSanctions };
    try {
      const rawSanctions = localStorage.getItem(`team_sanctions_${selectedTeam}`);
      if (rawSanctions) {
        customSanctions = { ...customSanctions, ...JSON.parse(rawSanctions) };
      }
    } catch {}

    players.forEach((p, idx) => {
      // Check official referee report (actas) first
      const actaStats = getPlayerActaStats(selectedTeam, p);

      let amarillas = actaStats ? actaStats.amarillas : 0;
      let rojas = actaStats ? actaStats.rojas : 0;
      let minutosLiga = actaStats ? actaStats.minutos : 0;
      let convocatorias = actaStats ? actaStats.convocatorias : 0;
      let titularidades = actaStats ? actaStats.titularidades : 0;
      let suplencias = actaStats ? actaStats.suplencias : 0;
      let goles = actaStats ? actaStats.goles : 0;
      let hadRedInLastMatch = false;

      // Scan sourceMatches for app-entered closed matches if not covered by actas
      let foundInMatches = false;
      sourceMatches.forEach((m, mIdx) => {
        const statsList: MatchPlayerStat[] = m.estadisticas?.jugadoras_stats || [];
        const convList: string[] = m.convocatoria || m.estadisticas?.convocatoria || [];

        const pStat = statsList.find(s => 
          s.playerId === p.id || 
          (s as any).id === p.id || 
          isPlayerMatch(s, p) || 
          normalizePlayerNameKey(s.nombre, s.apellidos) === normalizePlayerNameKey(p.nombre, p.apellidos)
        );

        const isConvocado = convList.includes(p.id) || !!pStat;

        if (isConvocado && !actaStats) {
          foundInMatches = true;
          convocatorias += 1;
        }

        if (pStat && !actaStats) {
          foundInMatches = true;
          if (pStat.titular) titularidades += 1;
          if (pStat.suplente) suplencias += 1;
          const matchMin = pStat.minutos !== undefined && pStat.minutos !== null
            ? pStat.minutos 
            : (pStat.titular ? matchDuration.totalMinutes : (pStat.suplente ? matchDuration.halfMinutes : 0));
          minutosLiga += matchMin;
          amarillas += (pStat.tarjetas_amarillas || 0);
          rojas += (pStat.tarjetas_rojas || 0);
          goles += (pStat.goles_metidos || 0);

          if (mIdx === 0 && (pStat.tarjetas_rojas || 0) > 0) {
            hadRedInLastMatch = true;
          }
        }
      });

      // If no actas and no source matches found, check player profile fields
      if (!actaStats && (!foundInMatches || convocatorias === 0)) {
        if (p.partidos_jugados || p.minutos_jugados || p.tarjetas_amarillas !== undefined) {
          convocatorias = p.convocatorias ?? p.partidos_jugados ?? 0;
          titularidades = p.titularidades ?? (convocatorias > 0 ? Math.round(convocatorias * 0.75) : 0);
          suplencias = p.suplencias ?? Math.max(0, convocatorias - titularidades);
          minutosLiga = p.minutos_jugados ?? (titularidades * matchDuration.totalMinutes + suplencias * matchDuration.halfMinutes);
          amarillas = p.tarjetas_amarillas ?? p.amarillas ?? 0;
          rojas = p.tarjetas_rojas ?? p.rojas ?? 0;
          goles = p.goles ?? 0;
        }
      }

      // Check if coach manually edited cards or sanction
      const keyName = normalizePlayerNameKey(p.nombre, p.apellidos);
      const playerSanction = customSanctions[p.id] || customSanctions[keyName];

      if (playerSanction && playerSanction.amarillasManuales !== undefined) {
        amarillas = playerSanction.amarillasManuales;
      }

      let estaSancionado = actaStats?.estaSancionado ?? false;
      let partidosSancion = actaStats?.partidosSancion ?? 0;
      let motivoSancion = actaStats?.motivoSancion ?? '';
      const esApercibido = actaStats?.esApercibido ?? (amarillas > 0 && amarillas % 5 === 4);

      if (playerSanction && typeof playerSanction.partidos === 'number' && playerSanction.partidos > 0) {
        estaSancionado = true;
        partidosSancion = playerSanction.partidos;
        motivoSancion = playerSanction.motivo || 'Sanción disciplinaria del Comité / Club';
      } else if (playerSanction && typeof playerSanction.partidos === 'number' && playerSanction.partidos === 0) {
        // Coach explicitly cleared/pardoned sanction
        estaSancionado = false;
        partidosSancion = 0;
      } else if (amarillas > 0 && amarillas % 5 === 0) {
        estaSancionado = true;
        partidosSancion = 1;
        motivoSancion = `Acumulación de ${amarillas} tarjetas amarillas (Ciclo RFFM)`;
      } else if (hadRedInLastMatch || rojas > 0) {
        estaSancionado = true;
        partidosSancion = 1;
        motivoSancion = 'Expulsión directa en última jornada disputada';
      }

      map[p.id] = {
        amarillas,
        rojas,
        minutosLiga,
        convocatorias,
        titularidades,
        suplencias,
        goles,
        estaSancionado,
        partidosSancion,
        motivoSancion,
        esApercibido
      };
    });

    return map;
  }, [matches, players, selectedTeam, matchDuration, teamSanctions, actasVersion]);


  // Plan de Partido & IA Táctica Modal state
  const [showPlanPartidoModal, setShowPlanPartidoModal] = useState<Match | null>(null);
  const [planRivalName, setPlanRivalName] = useState<string>('');
  const [planRivalSystem, setPlanRivalSystem] = useState<string>('1-4-4-2');
  const [planRivalNotes, setPlanRivalNotes] = useState<string>('');
  const [planMySystem, setPlanMySystem] = useState<string>('1-4-3-3');
  const [planTacticalAdvice, setPlanTacticalAdvice] = useState<{
    sistemaRecomendado: string;
    razonamientoSistema: string;
    objetivosTacticos: string[];
    puntosFuertesRival: string[];
    instruccionesPorPuesto: string;
    estrategiaBalonParado: string;
  } | null>(null);
  const [isAnalyzingTactics, setIsAnalyzingTactics] = useState<boolean>(false);
  const [savedMatchPlanId, setSavedMatchPlanId] = useState<string | null>(null);

  // Rival crests management modal state
  const [showRivalCrestsModal, setShowRivalCrestsModal] = useState<boolean>(false);
  const [crestModalTargetRival, setCrestModalTargetRival] = useState<string>('');

  // RFFM Group 50 Standings Modal state
  const [showStandingsModal, setShowStandingsModal] = useState<boolean>(false);

  const handleOpenPlanPartidoModal = async (match: Match | null) => {
    const targetMatch = match || ({
      id: 'custom-' + Date.now(),
      rival: '',
      fecha: new Date().toISOString().split('T')[0],
      hora: '10:00',
      tipo: 'Local',
      competicion: 'Liga',
      estado: 'Programado'
    } as Match);

    setShowPlanPartidoModal(targetMatch);
    setPlanRivalName(targetMatch.rival || '');
    setPlanRivalSystem('1-4-4-2');
    setPlanRivalNotes('');
    setPlanMySystem('1-4-3-3');
    setPlanTacticalAdvice(null);
    setSavedMatchPlanId(null);

    if (targetMatch.rival) {
      // Load local cached plan for this exact match first (prefer match date, fallback to rival name)
      try {
        const localRaw = localStorage.getItem(`team_gameplans_${selectedTeam}`);
        if (localRaw) {
          const parsedPlans = JSON.parse(localRaw);
          if (Array.isArray(parsedPlans)) {
            const exactLocal =
              parsedPlans.find(
                (p: any) =>
                  p?.rivalName === targetMatch.rival &&
                  String(p?.fechaPartido || '') === String(targetMatch.fecha || '')
              ) || parsedPlans.find((p: any) => p?.rivalName === targetMatch.rival);

            if (exactLocal) {
              setSavedMatchPlanId(exactLocal.id || null);
              setPlanRivalSystem(exactLocal.sistemaRival || '1-4-4-2');
              setPlanMySystem(exactLocal.sistema || '1-4-3-3');
              setPlanTacticalAdvice({
                sistemaRecomendado: exactLocal.sistema || '1-4-3-3',
                razonamientoSistema: exactLocal.puntos_fuertes_rival || '',
                objetivosTacticos: exactLocal.objetivos_tacticos
                  ? String(exactLocal.objetivos_tacticos).split('\n')
                  : [],
                puntosFuertesRival: [],
                instruccionesPorPuesto: exactLocal.alineacion_propuesta || '',
                estrategiaBalonParado: exactLocal.balon_parado || '',
              });
            }
          }
        }
      } catch {}

      try {
        const { data } = await supabase
          .from('match_plans')
          .select('*')
          .eq('team', selectedTeam)
          .eq('rival_name', targetMatch.rival);

        if (data && data.length > 0) {
          const plan =
            data.find(
              (d: any) => String(d?.fecha_partido || '') === String(targetMatch.fecha || '')
            ) || data[0];
          setSavedMatchPlanId(plan.id);
          setPlanRivalSystem(plan.sistema_rival || '1-4-4-2');
          setPlanMySystem(plan.sistema || '1-4-3-3');
          setPlanTacticalAdvice({
            sistemaRecomendado: plan.sistema || '1-4-3-3',
            razonamientoSistema: plan.puntos_fuertes_rival || '',
            objetivosTacticos: plan.objetivos_tacticos ? plan.objetivos_tacticos.split('\n') : [],
            puntosFuertesRival: [],
            instruccionesPorPuesto: plan.alineacion_propuesta || '',
            estrategiaBalonParado: plan.balon_parado || ''
          });
        }
      } catch (e) {
        console.warn('Could not fetch existing match plan:', e);
      }
    }
  };

  const handleGenerateAiTacticsInPartidos = async () => {
    if (!planRivalSystem) {
      toast.error('Selecciona el sistema con el que juega el equipo rival.');
      return;
    }

    setIsAnalyzingTactics(true);
    const toastId = toast.loading('Calculando contra-estrategia e informes tácticos para el partido...');

    try {
      const data = await getTacticalAdvice({
        teamName: selectedTeam,
        rivalName: planRivalName || showPlanPartidoModal?.rival || 'Equipo Rival',
        rivalSystem: planRivalSystem,
        rivalNotes: planRivalNotes,
        myRoster: players
      });

      setPlanTacticalAdvice(data);
      if (data?.sistemaRecomendado) {
        setPlanMySystem(data.sistemaRecomendado);
      }
      toast.success('¡Análisis táctico y sistema recomendado cargados con éxito!', { id: toastId });
    } catch (err) {
      console.warn('Fallback tactical advice generated:', err);
      const fallback = generateLocalTacticalAdvice(
        planRivalSystem,
        planRivalName || showPlanPartidoModal?.rival || 'Equipo Rival',
        players,
        selectedTeam
      );
      setPlanTacticalAdvice(fallback);
      setPlanMySystem(fallback.sistemaRecomendado);
      toast.success('¡Análisis táctico cargado!', { id: toastId });
    } finally {
      setIsAnalyzingTactics(false);
    }
  };

  const handleSavePlanPartidoFromModal = async () => {
    if (!showPlanPartidoModal) return;
    const rival = planRivalName || showPlanPartidoModal.rival || 'Rival Genérico';
    const matchDate = showPlanPartidoModal.fecha || new Date().toISOString().split('T')[0];

    const payload = {
      team: selectedTeam,
      rival_name: rival,
      fecha_partido: matchDate,
      sistema: planMySystem,
      sistema_rival: planRivalSystem,
      objetivos_tacticos: planTacticalAdvice ? (Array.isArray(planTacticalAdvice.objetivosTacticos) ? planTacticalAdvice.objetivosTacticos.join('\n') : planTacticalAdvice.objetivosTacticos) : '',
      alineacion_propuesta: planTacticalAdvice ? planTacticalAdvice.instruccionesPorPuesto : '',
      puntos_fuertes_rival: planTacticalAdvice ? planTacticalAdvice.razonamientoSistema : '',
      balon_parado: planTacticalAdvice ? planTacticalAdvice.estrategiaBalonParado : '',
    };

    const toastId = toast.loading('Guardando plan de partido...');

    try {
      if (savedMatchPlanId) {
        await supabase.from('match_plans').update(payload).eq('id', savedMatchPlanId);
      } else {
        const { data, error } = await supabase.from('match_plans').insert([payload]).select();
        if (!error && data && data[0]) {
          setSavedMatchPlanId(data[0].id);
        }
      }

      const newPlanId = savedMatchPlanId || crypto.randomUUID();
      if (!savedMatchPlanId) {
        setSavedMatchPlanId(newPlanId);
      }

      // Sync local storage
      const localKey = `team_gameplans_${selectedTeam}`;
      const existingStr = localStorage.getItem(localKey);
      const existing = existingStr ? JSON.parse(existingStr) : [];
      const newPlanObj = {
        id: newPlanId,
        rivalName: rival,
        fechaPartido: matchDate,
        sistema: planMySystem,
        sistemaRival: planRivalSystem,
        objetivos_tacticos: payload.objetivos_tacticos,
        alineacion_propuesta: payload.alineacion_propuesta,
        puntos_fuertes_rival: payload.puntos_fuertes_rival,
        balon_parado: payload.balon_parado,
        fecha_creacion: new Date().toISOString().split('T')[0]
      };
      const updated = [
        newPlanObj,
        ...existing.filter(
          (p: any) =>
            !(
              p.rivalName === rival &&
              String(p.fechaPartido || '') === String(matchDate || '')
            )
        )
      ];
      localStorage.setItem(localKey, JSON.stringify(updated));

      if (isFirebaseAuthReady()) {
        await upsertMatchPlansToFirestore([newPlanObj], selectedTeam);
      }

      toast.success('¡Plan de partido guardado correctamente en la base de datos!', { id: toastId });
    } catch (err) {
      console.warn('Error saving match plan:', err);
      toast.success('Plan de partido guardado localmente.', { id: toastId });
    }
  };

  const handleSharePlanWhatsapp = () => {
    if (!showPlanPartidoModal) return;
    const rival = planRivalName || showPlanPartidoModal.rival || 'Rival';
    const sysRival = planRivalSystem;
    const sysMine = planMySystem;
    
    let msg = `📋 *PLAN DE PARTIDO & ESTRATEGIA TÁCTICA IA* 📋\n\n`;
    msg += `⚽ *${selectedTeam} vs ${rival}*\n`;
    msg += `🛡️ *Sistema del Rival:* ${sysRival}\n`;
    msg += `⚡ *Nuestro Sistema Recomendado (IA):* ${sysMine}\n\n`;

    if (planTacticalAdvice) {
      msg += `💡 *Análisis Táctico de Neutralización:*\n${planTacticalAdvice.razonamientoSistema}\n\n`;
      if (planTacticalAdvice.objetivosTacticos?.length) {
        msg += `🎯 *Objetivos Clave:*\n${planTacticalAdvice.objetivosTacticos.map(o => `• ${o}`).join('\n')}\n\n`;
      }
      if (planTacticalAdvice.estrategiaBalonParado) {
        msg += `📐 *Estrategia ABP:*\n${planTacticalAdvice.estrategiaBalonParado}\n\n`;
      }
    }

    msg += `💪 ¡Vamos Gestión global de equipo! ¡A ganar! ⚽💙🤍`;

    window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(msg)}`, '_blank');
  };

  // Generate official club corporate message for WhatsApp convocatoria
  const generateCorporateWhatsappMessage = (
    match: Match,
    convocadasIds: string[],
    allPlayers: any[],
    teamName: string,
    citHora: string,
    citLugar: string,
    citEquip: string,
    citObs: string,
    citMotivacional: string
  ) => {
    const isLocal = match.tipo === 'Local';
    const rffmMeta = (match.estadisticas as any)?.rffm_meta;
    const isRffmOfficial = rffmMeta?.source === 'rffm_calendar';
    const clubLabel =
      isRffmOfficial && rffmMeta?.ourRffmTeamName
        ? String(rffmMeta.ourRffmTeamName).toUpperCase()
        : 'GESTIÓN GLOBAL DE EQUIPO';
    const matchTitle = isLocal 
      ? `${clubLabel} 🆚 ${match.rival.toUpperCase()}`
      : `${match.rival.toUpperCase()} 🆚 ${clubLabel}`;

    const convokedPlayers = allPlayers.filter(p => convocadasIds.includes(p.id));

    const posOrder: Record<string, number> = {
      'Portera': 1, 'Portero': 1, 'GK': 1,
      'Defensa': 2, 'Lateral': 2, 'Central': 2, 'CB': 2, 'LB': 2, 'RB': 2,
      'Centrocampista': 3, 'Medio': 3, 'Pivote': 3, 'MC': 3, 'MCD': 3, 'MCO': 3,
      'Delantera': 4, 'Delantero': 4, 'Extremo': 4, 'DC': 4, 'EI': 4, 'ED': 4
    };

    const getPosIcon = (pos: string) => {
      const p = (pos || '').toLowerCase();
      if (p.includes('port') || p.includes('gk')) return '🧤';
      if (p.includes('def') || p.includes('lateral') || p.includes('cb')) return '🛡️';
      if (p.includes('med') || p.includes('centro') || p.includes('pivote') || p.includes('mc')) return '⚙️';
      if (p.includes('del') || p.includes('extrem') || p.includes('dc')) return '⚡';
      return '⚽';
    };

    const sortedList = [...convokedPlayers].sort((a, b) => {
      const posA = posOrder[a.posicion] || 99;
      const posB = posOrder[b.posicion] || 99;
      if (posA !== posB) return posA - posB;
      const numA = parseInt(a.dorsal) || 99;
      const numB = parseInt(b.dorsal) || 99;
      return numA - numB;
    });

    const isTeamFemale = (teamName || '').trim().toUpperCase() === 'SENIOR FEMENINO' || (teamName || '').toUpperCase().includes('FEMENIN');
    const plNounPlural = isTeamFemale ? 'jugadoras' : 'jugadores';
    const plNounPluralUpper = isTeamFemale ? 'JUGADORAS' : 'JUGADORES';
    const convNounUpper = isTeamFemale ? 'CONVOCADAS' : 'CONVOCADOS';
    const convNoun = isTeamFemale ? 'convocadas' : 'convocados';

    const playersListText = sortedList.length > 0
      ? sortedList.map((p, index) => {
          const numStr = String(index + 1).padStart(2, '0');
          const dorsalStr = p.dorsal ? `#${p.dorsal}` : '';
          const icon = getPosIcon(p.posicion);
          const nameToDisplay = (p.apodo && p.apodo.trim()) ? p.apodo.trim() : p.nombre;
          return `${numStr}. ${icon} ${dorsalStr} ${nameToDisplay}`.trim();
        }).join('\n')
      : `_(No se han seleccionado ${plNounPlural} ${convNoun} aún)_`;

    let formattedDate = !match.fecha || match.fecha.toLowerCase() === 'pendiente' ? 'Fecha por definir' : match.fecha;
    if (match.fecha && match.fecha.toLowerCase() !== 'pendiente') {
      try {
        const parts = match.fecha.split('-');
        if (parts.length === 3) {
          const dateObj = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
          formattedDate = dateObj.toLocaleDateString('es-ES', {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
            year: 'numeric'
          });
          formattedDate = formattedDate.charAt(0).toUpperCase() + formattedDate.slice(1);
        }
      } catch (e) {
        formattedDate = match.fecha;
      }
    }

    const formattedHoraLine = match.hora && String(match.hora).trim() ? `${match.hora} h` : 'Por definir';
    const appJ =
      isRffmOfficial
        ? rffmMeta?.appJornada ||
          resolveAppDisplayJornada(Number(rffmMeta?.jornada || 0), {
            teamName,
            temporadaId: rffmMeta?.temporadaId,
            competicionId: rffmMeta?.competicionId,
            grupoId: rffmMeta?.grupoId,
          }) ||
          rffmMeta?.jornada
        : null;
    const jornadaLabel = appJ ? ` • JORNADA ${appJ}` : '';

    return `💙🤍 *GESTIÓN GLOBAL DE EQUIPO* 🤍💙
📋 *CONVOCATORIA OFICIAL DE PARTIDO*
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

🏆 *COMPETICIÓN:* ${match.competicion.toUpperCase()}${jornadaLabel} (${teamName.toUpperCase()})
⚔️ *ENCUENTRO:* ${isLocal ? '🏠 LOCAL' : '🚌 VISITANTE'} • ${matchTitle}
📅 *FECHA:* ${formattedDate}
⏰ *HORA DE PARTIDO:* ${formattedHoraLine}
📍 *LUGAR / CAMPO:* ${citLugar || (isLocal ? 'Campo Municipal (Principal)' : match.rival)}
⏱️ *HORA DE CITACIÓN:* ${citHora || (match.hora ? '1 hora antes del encuentro' : 'Por definir')}
👕 *INDUMENTARIA:* ${citEquip || '1ª Equipación Oficial (Azul Marino, Blanco, Azul Turquesa) + Chándal'}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
👥 *${plNounPluralUpper} ${convNounUpper} (${sortedList.length})*:
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
${playersListText}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
📌 *NOTAS & RECOMENDACIONES:*
${citObs || '• Acudir con puntualidad.\n• Confirmar asistencia en el grupo.'}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
💙🤍 *${citMotivacional || '¡VAMOS GESTIÓN GLOBAL DE EQUIPO! ¡A POR LA VICTORIA!'}* ⚽🔥
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`;
  };

  // Helper to sync latest player photos from Plantilla / LocalStorage / Scouting / Official list
  const syncLatestPlayerPhotos = (currentPlayers: any[], teamName: string) => {
    try {
      const rosterKey = `team_roster_${teamName}`;
      const savedRoster = localStorage.getItem(rosterKey);
      const localList: any[] = savedRoster ? JSON.parse(savedRoster) : [];
      
      const scList = getScoutingLocalPlayers();

      const updated = currentPlayers.map(p => {
        let bestFoto = cleanPhotoUrl(p.foto_url);
        
        // 1. Check localList (Plantilla)
        if (!bestFoto) {
          const matchedLocal = localList.find(lp => isPlayerMatch(lp, p));
          if (matchedLocal?.foto_url) {
            bestFoto = cleanPhotoUrl(matchedLocal.foto_url);
          }
        }

        // 2. Check scouting_local_players
        if (!bestFoto && scList.length > 0) {
          const matchedSc = scList.find(sp => isPlayerMatch(sp, p));
          if (matchedSc?.foto_url) {
            bestFoto = cleanPhotoUrl(matchedSc.foto_url);
          }
        }

        // 3. Check JUGADORAS_ADJUNTAS
        if (!bestFoto) {
          const matchedOj = JUGADORAS_ADJUNTAS.find(oj => isPlayerMatch(oj, p));
          if (matchedOj?.foto_url) {
            bestFoto = cleanPhotoUrl(matchedOj.foto_url);
          }
        }

        let bestApodo = (p.apodo || '').trim();
        if (!bestApodo) {
          const matchedLocal = localList.find(lp => isPlayerMatch(lp, p));
          if (matchedLocal?.apodo) bestApodo = matchedLocal.apodo.trim();
        }
        if (!bestApodo && scList.length > 0) {
          const matchedSc = scList.find(sp => isPlayerMatch(sp, p));
          if (matchedSc?.apodo) bestApodo = matchedSc.apodo.trim();
        }

        let bestPosicion = (p.posicion || '').trim();
        if (!bestPosicion || bestPosicion === 'Campo' || bestPosicion === 'Jugadora') {
          const matchedLocal = localList.find(lp => isPlayerMatch(lp, p));
          if (matchedLocal?.posicion && matchedLocal.posicion !== 'Campo') bestPosicion = matchedLocal.posicion;
        }
        if (!bestPosicion || bestPosicion === 'Campo' || bestPosicion === 'Jugadora') {
          const matchedSc = scList.find(sp => isPlayerMatch(sp, p));
          if (matchedSc?.posicion && matchedSc.posicion !== 'Campo') bestPosicion = matchedSc.posicion;
        }
        if (!bestPosicion || bestPosicion === 'Campo' || bestPosicion === 'Jugadora') {
          const matchedOj = JUGADORAS_ADJUNTAS.find(oj => isPlayerMatch(oj, p));
          if (matchedOj?.posicion) bestPosicion = matchedOj.posicion;
        }

        let bestDorsal = (p.dorsal || '').trim();
        if (!bestDorsal) {
          const matchedLocal = localList.find(lp => isPlayerMatch(lp, p));
          if (matchedLocal?.dorsal) bestDorsal = matchedLocal.dorsal;
        }
        if (!bestDorsal) {
          const matchedOj = JUGADORAS_ADJUNTAS.find(oj => isPlayerMatch(oj, p));
          if (matchedOj?.dorsal) bestDorsal = matchedOj.dorsal;
        }

        return {
          ...p,
          apodo: bestApodo || p.apodo || '',
          posicion: bestPosicion || p.posicion || 'Campo',
          dorsal: bestDorsal || p.dorsal || '',
          foto_url: bestFoto || p.foto_url || ''
        };
      });

      // Deduplicate
      const seen = new Set<string>();
      return updated.filter(p => {
        const k = normalizePlayerNameKey(p.nombre, p.apellidos);
        if (!k || seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    } catch {
      return currentPlayers;
    }
  };

  // Open convocatoria modal
  const handleOpenConvocatoriaModal = (match: Match) => {
    // Re-sync latest player photos from Plantilla so newly uploaded photos appear immediately
    const updatedPlayers = syncLatestPlayerPhotos(players, selectedTeam);
    setPlayers(updatedPlayers);
    setShowConvocatoriaModal(match);
    
    const validPlayerIds = new Set(updatedPlayers.map(p => p.id));
    const rawConv = match.convocatoria || match.estadisticas?.convocatoria || [];
    // Ensure we only load unique, valid IDs for active players in the current team
    const cleanConv = rawConv.filter((id, idx, arr) => validPlayerIds.has(id) && arr.indexOf(id) === idx);
    setSelectedConvocadas(cleanConv);

    let defaultCitHora = match.estadisticas?.hora_citacion || match.hora_citacion || '';
    if (!defaultCitHora && match.hora) {
      defaultCitHora = calculateDefaultCitacionHora(match.hora);
    }
    setCitacionHora(defaultCitHora);

    const defaultLugar = match.estadisticas?.lugar || match.lugar || 
      (match.tipo === 'Local' ? 'Campo Municipal (Principal)' : `Campo Municipal del Rival (${match.rival})`);
    setCitacionLugar(defaultLugar);

    const defaultEquip = match.estadisticas?.equipacion || match.equipacion || '1ª Equipación Oficial (Azul Marino, Blanco, Azul Turquesa) + Chándal';
    setCitacionEquipacion(defaultEquip);

    const defaultNotas = match.estadisticas?.observaciones || match.observaciones || 
      '• Acudir con puntualidad a la hora fijada.\n• Confirmar recepción del mensaje en el grupo de WhatsApp.';
    setCitacionNotas(defaultNotas);

    const defaultMotivacional = match.estadisticas?.mensaje_motivacional || match.mensaje_motivacional || 
      MOTIVATIONAL_PHRASES[Math.floor(Math.random() * MOTIVATIONAL_PHRASES.length)];
    setCitacionMensajeMotivacional(defaultMotivacional);

    setIsMsgCustomEdited(false);
    setActiveConvocatoriaTab('fifa');
  };

  const withResolvedRffmScore = (match: Match): Match => {
    const hasSavedGoals =
      (match.goles_favor !== undefined && match.goles_favor !== null) ||
      (match.goles_contra !== undefined && match.goles_contra !== null);
    if (hasSavedGoals) return match;
    if ((match.estadisticas as any)?.rffm_meta?.source !== 'rffm_calendar') return match;

    const resolved = resolveOfficialMatchScore(match, currentConfig.matches);
    if (!resolved) return match;

    const isLocal = match.tipo !== 'Visitante';
    return {
      ...match,
      goles_favor: isLocal ? resolved.homeGoals : resolved.awayGoals,
      goles_contra: isLocal ? resolved.awayGoals : resolved.homeGoals,
    };
  };

  const findFederatedActaForMatch = (match: Match) => {
    const configMatches = currentConfig.matches || [];
    if (configMatches.length === 0) return undefined;

    const rffmMeta = (match.estadisticas as any)?.rffm_meta;
    const codacta = String(rffmMeta?.codacta || '').trim();
    if (codacta) {
      const byCodacta = configMatches.find((cm) => String(cm.codacta || '').trim() === codacta);
      if (byCodacta) return byCodacta;
    }

    const officialJ = Number(rffmMeta?.jornada || 0);
    if (officialJ > 0) {
      const localTarget = String(rffmMeta?.localTeamName || '').trim().toLowerCase();
      const visitTarget = String(rffmMeta?.visitanteTeamName || '').trim().toLowerCase();
      const byJornada = configMatches.find(
        (cm) =>
          Number(cm.jornada || 0) === officialJ &&
          ((!localTarget || String(cm.local || '').trim().toLowerCase() === localTarget) &&
            (!visitTarget || String(cm.visitante || '').trim().toLowerCase() === visitTarget))
      );
      if (byJornada) return byJornada;
    }

    const rivalClean = (match.rival || '').trim().toLowerCase();
    if (!rivalClean) return undefined;
    return configMatches.find(
      (m) =>
        (m.local && m.local.toLowerCase().includes(rivalClean)) ||
        (m.visitante && m.visitante.toLowerCase().includes(rivalClean))
    );
  };

  // Open stats tracker modal with latest deduplicated players
  const handleOpenStatsTrackerModal = (match: Match) => {
    const updatedPlayers = syncLatestPlayerPhotos(players, selectedTeam);
    setPlayers(updatedPlayers);
    const targetNorm = sanitizeFirestoreId(match.id);
    const latestMatch =
      matches.find((m) => sanitizeFirestoreId(m.id) === targetNorm || m.id === match.id) || match;
    setShowStatsTrackerModal(withResolvedRffmScore(latestMatch));
  };

  // Helper to generate poster image data URL using html-to-image with html2canvas fallback
  const getPosterDataUrl = async (el: HTMLElement): Promise<string> => {
    const isLight = el.id === 'hoja-oficial-export';
    const bg = isLight ? '#ffffff' : '#07090e';
    // Primary approach: html-to-image (handles modern Tailwind v4 oklch colors natively)
    try {
      const dataUrl = await toPng(el, {
        quality: 0.95,
        pixelRatio: 2,
        backgroundColor: bg,
        cacheBust: true
      });
      if (dataUrl && dataUrl.length > 200) {
        return dataUrl;
      }
    } catch (err1) {
      console.warn('html-to-image failed, trying html2canvas fallback:', err1);
    }

    // Secondary fallback: html2canvas with sanitized styles
    try {
      const canvas = await html2canvas(el, {
        scale: 2,
        useCORS: true,
        allowTaint: true,
        backgroundColor: bg,
        logging: false,
        onclone: (clonedDoc) => {
          const clonedEl = clonedDoc.getElementById(el.id);
          if (clonedEl) {
            clonedEl.style.transform = 'none';
            clonedEl.style.maxHeight = 'none';
            clonedEl.style.overflow = 'visible';
            const blurNodes = clonedEl.querySelectorAll<HTMLElement>('.blur-3xl, [class*="blur"]');
            blurNodes.forEach((node) => {
              node.style.display = 'none';
            });
          }
        }
      });
      return canvas.toDataURL('image/png');
    } catch (err2) {
      console.error('All poster generation attempts failed:', err2);
      throw err2;
    }
  };

  // Export FIFA Convocatoria Poster to PDF
  const handleExportFifaPdf = async () => {
    const el = document.getElementById('fifa-poster-export');
    if (!el) {
      toast.error('No se encontró el lienzo del cartel.');
      return;
    }
    const toastId = toast.loading('Generando PDF estilo EA FC / FIFA...');
    try {
      const imgData = await getPosterDataUrl(el);
      const img = new Image();
      img.src = imgData;
      await new Promise((resolve) => {
        img.onload = resolve;
        img.onerror = resolve;
      });

      const imgW = img.width || 500;
      const imgH = img.height || 1000;
      
      // Calculate exact vertical height in mm for 210mm width (A4 width)
      const mmWidth = 210;
      const mmHeight = Math.round((imgH * mmWidth) / imgW);

      const pdf = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: [mmWidth, mmHeight] // Custom vertical page size matching exact image aspect ratio
      });

      pdf.addImage(imgData, 'PNG', 0, 0, mmWidth, mmHeight);
      
      const cleanTeam = selectedTeam.replace(/[^a-zA-Z0-9_-]/g, '_');
      const cleanRival = (showConvocatoriaModal?.rival || 'Rival').replace(/[^a-zA-Z0-9_-]/g, '_');
      const filename = `Cartel_FIFA_${cleanTeam}_vs_${cleanRival}.pdf`;
      pdf.save(filename);
      
      toast.dismiss(toastId);
      toast.success('¡PDF estilo FIFA vertical generado y descargado correctamente!');
    } catch (err) {
      console.error('Error al exportar PDF:', err);
      toast.dismiss(toastId);
      toast.error('Ocurrió un error al generar el PDF. Reinténtalo.');
    }
  };

  // Export Official Matchday Sheet A4 (Hoja de Convocatoria A4) to PDF
  const handleExportHojaA4Pdf = async () => {
    const el = document.getElementById('hoja-oficial-export');
    if (!el) {
      toast.error('No se encontró el documento de la hoja de convocatoria.');
      return;
    }
    const toastId = toast.loading('Generando PDF de la Hoja de Convocatoria Oficial...');
    try {
      const imgData = await getPosterDataUrl(el);
      const pdf = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: 'a4'
      });

      // A4 dimensions: 210mm x 297mm
      pdf.addImage(imgData, 'PNG', 0, 0, 210, 297);
      
      const cleanTeam = selectedTeam.replace(/[^a-zA-Z0-9_-]/g, '_');
      const cleanRival = (showConvocatoriaModal?.rival || 'Rival').replace(/[^a-zA-Z0-9_-]/g, '_');
      const filename = `Hoja_Convocatoria_${cleanTeam}_vs_${cleanRival}.pdf`;
      pdf.save(filename);
      
      toast.dismiss(toastId);
      toast.success('¡Hoja oficial de convocatoria en PDF A4 descargada correctamente!');
    } catch (err) {
      console.error('Error al exportar PDF:', err);
      toast.dismiss(toastId);
      toast.error('Ocurrió un error al generar el PDF de la hoja.');
    }
  };

  // Export FIFA Convocatoria Poster to PNG for direct WhatsApp attachment
  const handleExportFifaPng = async () => {
    const el = document.getElementById('fifa-poster-export');
    if (!el) {
      toast.error('No se encontró el lienzo del cartel.');
      return;
    }
    const toastId = toast.loading('Generando cartel FIFA en HD...');
    try {
      const imgData = await getPosterDataUrl(el);
      const link = document.createElement('a');
      
      const cleanTeam = selectedTeam.replace(/[^a-zA-Z0-9_-]/g, '_');
      const cleanRival = (showConvocatoriaModal?.rival || 'Rival').replace(/[^a-zA-Z0-9_-]/g, '_');
      const filename = `Cartel_FIFA_${cleanTeam}_vs_${cleanRival}.png`;
      
      link.download = filename;
      link.href = imgData;
      link.target = '_blank';
      document.body.appendChild(link);
      link.click();
      setTimeout(() => {
        if (document.body.contains(link)) {
          document.body.removeChild(link);
        }
      }, 100);
      
      toast.dismiss(toastId);
      toast.success('¡Imagen HD guardada! Ya puedes adjuntarla en tu grupo de WhatsApp.');
    } catch (err) {
      console.error('Error al exportar PNG:', err);
      toast.dismiss(toastId);
      toast.error('Error al generar la imagen. Reinténtalo.');
    }
  };

  // Sync WhatsApp template text
  useEffect(() => {
    if (showConvocatoriaModal && !isMsgCustomEdited) {
      const msg = generateCorporateWhatsappMessage(
        showConvocatoriaModal,
        selectedConvocadas,
        players,
        selectedTeam,
        citacionHora,
        citacionLugar,
        citacionEquipacion,
        citacionNotas,
        citacionMensajeMotivacional
      );
      setWhatsappMsgText(msg);
    }
  }, [showConvocatoriaModal, selectedConvocadas, players, selectedTeam, citacionHora, citacionLugar, citacionEquipacion, citacionNotas, citacionMensajeMotivacional, isMsgCustomEdited]);

  // Load roster and matches on team change
  useEffect(() => {
    let cancelled = false;
    const activeTeam = selectedTeam;

    const fetchTeamRosterAndMatches = async () => {
      const rosterKey = `team_roster_${activeTeam}`;
      const savedRoster = localStorage.getItem(rosterKey);
      let localList: any[] = [];
      if (savedRoster) {
        try {
          localList = JSON.parse(savedRoster);
        } catch {}
      }

      const deletedKey = `team_deleted_players_${activeTeam}`;
      const deletedSaved = localStorage.getItem(deletedKey);
      const deletedPlayers: { id?: string; fullName: string }[] = deletedSaved ? JSON.parse(deletedSaved) : [];

      const isDeletedPlayer = (id: string, nombre: string, apellidos: string = '') => {
        const normKey = normalizePlayerNameKey(nombre, apellidos);
        const simpleFullName = `${(nombre || '').trim()} ${(apellidos || '').trim()}`.toLowerCase();
        return deletedPlayers.some(
          dp => (dp.id && dp.id === id) || dp.fullName === normKey || dp.fullName === simpleFullName
        );
      };

      const officialTeamPlayers = activeTeam === 'SENIOR FEMENINO' ? JUGADORAS_ADJUNTAS.map(j => ({
        id: j.id,
        nombre: j.nombre,
        apellidos: j.apellidos,
        dorsal: j.dorsal,
        posicion: j.posicion,
        foto_url: cleanPhotoUrl(j.foto_url)
      })) : [];

      let currentRoster: any[] = Array.isArray(localList) ? [...localList] : [];

      // Filter out deleted players, demo entries and invalid empty names
      currentRoster = currentRoster.filter(p => {
        const cleanN = (p.nombre || '').trim();
        const cleanA = (p.apellidos || '').trim();
        if (!cleanN) return false;
        if (cleanN.toUpperCase() === 'JUGADORA' && (!cleanA || cleanA.toUpperCase() === 'JUGADORA')) return false;
        const isDemo = activeTeam === 'SENIOR FEMENINO' && (cleanN === 'Carlos' || cleanN === 'Marcos' || (cleanN === 'Marina' && cleanA === 'Sierra Garcia'));
        if (isDemo) return false;
        return !isDeletedPlayer(p.id, cleanN, cleanA);
      });

      // Merge official players for Senior Femenino if missing
      officialTeamPlayers.forEach(oj => {
        if (!isDeletedPlayer(oj.id, oj.nombre, oj.apellidos)) {
          const exists = currentRoster.some(p => isPlayerMatch(p, oj) || normalizePlayerNameKey(p.nombre, p.apellidos) === normalizePlayerNameKey(oj.nombre, oj.apellidos));
          if (!exists) {
            currentRoster.push(oj);
          }
        }
      });

      // Sync photos and details from IndexedDB-backed local scouting players
      try {
        await ensureScoutingPlayersHydrated().catch(() => []);
        if (cancelled) return;
        const scList = getScoutingLocalPlayers();
        if (Array.isArray(scList) && scList.length > 0) {
          currentRoster = currentRoster.map(p => {
            const scPlayer = scList.find(sp => isPlayerMatch(sp, p) || normalizePlayerNameKey(sp.nombre, sp.apellidos) === normalizePlayerNameKey(p.nombre, p.apellidos));
            if (scPlayer) {
              return {
                ...p,
                foto_url: scPlayer.foto_url ? cleanPhotoUrl(scPlayer.foto_url) : cleanPhotoUrl(p.foto_url),
                dorsal: p.dorsal || scPlayer.dorsal || '',
                posicion: p.posicion && p.posicion !== 'Jugadora' ? p.posicion : (scPlayer.posicion || p.posicion)
              };
            }
            return p;
          });
        }
      } catch {}

      if (cancelled) return;

      // Deduplicate strictly by normalizePlayerNameKey
      const cleanDeduplicatedRoster: any[] = [];
      const seenKeys = new Set<string>();

      currentRoster.forEach(p => {
        const cleanNombre = (p.nombre || '').trim();
        const cleanApellidos = (p.apellidos || '').trim() === 'Marta Pulido' ? 'Pulido' : (p.apellidos || '').trim();
        if (!cleanNombre) return;
        if (cleanNombre.toUpperCase() === 'JUGADORA' && (!cleanApellidos || cleanApellidos.toUpperCase() === 'JUGADORA')) return;

        const keyStr = normalizePlayerNameKey(cleanNombre, cleanApellidos);
        if (!seenKeys.has(keyStr) && !isDeletedPlayer(p.id, cleanNombre, cleanApellidos)) {
          seenKeys.add(keyStr);
          cleanDeduplicatedRoster.push({
            ...p,
            nombre: cleanNombre,
            apellidos: cleanApellidos,
            foto_url: cleanPhotoUrl(p.foto_url)
          });
        }
      });

      // Sort by dorsal (numeric)
      cleanDeduplicatedRoster.sort((a, b) => (parseInt(a.dorsal) || 999) - (parseInt(b.dorsal) || 999));

      setPlayers(cleanDeduplicatedRoster);
      localStorage.setItem(rosterKey, JSON.stringify(cleanDeduplicatedRoster));

      ensurePreSyncMatchSafetyBackup();

      const key = `team_matches_${activeTeam}`;
      const deletedMatchIds = getDeletedMatchIdsForTeam(activeTeam);

      let localMatches: Match[] = [];
      const savedLocal = localStorage.getItem(key);
      if (savedLocal) {
        try {
          const parsed = JSON.parse(savedLocal);
          if (Array.isArray(parsed)) {
            localMatches = parsed;
          }
        } catch {}
      }

      let dbMatches: Match[] = [];
      try {
        const { data, error } = await supabase
          .from('team_matches')
          .select('*')
          .eq('team', activeTeam)
          .order('fecha', { ascending: false });

        if (!error && Array.isArray(data) && data.length > 0) {
          dbMatches = data.map(item => {
            const stats = item.estadisticas || {};
            return {
              id: item.id,
              rival: item.rival,
              fecha: item.fecha,
              hora: item.hora,
              tipo: item.tipo as any,
              competicion: item.competicion as any,
              estado: item.estado as any,
              goles_favor: item.goles_favor !== null && item.goles_favor !== undefined ? item.goles_favor : undefined,
              goles_contra: item.goles_contra !== null && item.goles_contra !== undefined ? item.goles_contra : undefined,
              acta: item.acta || undefined,
              feedback_post_partido: item.feedback_post_partido || stats.feedback_post_partido || undefined,
              convocatoria: stats.convocatoria || item.convocatoria || [],
              hora_citacion: stats.hora_citacion || item.hora_citacion || '',
              lugar: stats.lugar || item.lugar || '',
              equipacion: stats.equipacion || item.equipacion || '',
              observaciones: stats.observaciones || item.observaciones || '',
              mensaje_motivacional: stats.mensaje_motivacional || item.mensaje_motivacional || '',
              estadisticas: stats
            };
          });
        }
      } catch (err) {
        console.warn('Exception fetching matches from local DB table:', err);
      }
      if (cancelled) return;

      let cloudMatches: Match[] = [];
      if (isFirebaseAuthReady()) {
        try {
          const fetchedCloud = await fetchTeamMatchesFromFirestore(activeTeam);
          if (Array.isArray(fetchedCloud)) {
            cloudMatches = fetchedCloud;
          }
        } catch (err) {
          console.warn('Exception fetching matches from Firestore:', err);
        }
      }
      if (cancelled) return;

      const latestDeletedIds = getDeletedMatchIdsForTeam(activeTeam);
      const merged = mergeMatchRecords(
        cloudMatches,
        mergeMatchRecords(localMatches, dbMatches, latestDeletedIds),
        latestDeletedIds
      );

      // Reconcile official RFFM league matches exclusively from IndexedDB competition cache (SENIOR FEMENINO)
      await hydrateCompetitionMatchesFromIndexedDb().catch(() => {});
      if (cancelled) return;
      let compConfig = getTeamCompetitionConfig(activeTeam);
      if (!Array.isArray(compConfig.matches) || compConfig.matches.length === 0) {
        await ensureTeamCompetitionMatchesLoaded(activeTeam).catch(() => false);
        if (cancelled) return;
        compConfig = getTeamCompetitionConfig(activeTeam);
      }

      const reconciled = reconcileOfficialLeagueMatchesFromCalendar({
        teamName: activeTeam,
        competitionConfig: compConfig,
        existingMatches: merged,
        deletedIds: latestDeletedIds,
      });
      const finalMatches = reconciled.nextMatches as Match[];
      if (cancelled) return;

      if (finalMatches.length > 0 || savedLocal !== null) {
        setMatches(finalMatches);
        try {
          localStorage.setItem(key, JSON.stringify(finalMatches));
        } catch (storageErr) {
          console.warn('Error saving reconciled matches to localStorage:', storageErr);
        }

        if (reconciled.changedMatches.length > 0) {
          try {
            for (const changedMatch of reconciled.changedMatches) {
              if (cancelled) return;
              const statsToSave = {
                ...(changedMatch.estadisticas || {}),
                lugar: changedMatch.lugar || changedMatch.estadisticas?.lugar || '',
              };
              await supabase.from('team_matches').upsert(
                {
                  id: changedMatch.id,
                  team: activeTeam,
                  rival: changedMatch.rival,
                  fecha: changedMatch.fecha,
                  hora: changedMatch.hora,
                  tipo: changedMatch.tipo,
                  competicion: changedMatch.competicion,
                  estado: changedMatch.estado,
                  goles_favor: changedMatch.goles_favor ?? null,
                  goles_contra: changedMatch.goles_contra ?? null,
                  acta: changedMatch.acta ?? null,
                  estadisticas: statsToSave,
                },
                { onConflict: 'id' }
              );
            }
          } catch (tableErr) {
            console.warn('Error persisting reconciled matches to local table store:', tableErr);
          }
        }

        if (!cancelled && isFirebaseAuthReady()) {
          const toBackfill = findMatchesNeedingCloudSync(finalMatches, cloudMatches);
          if (toBackfill.length > 0) {
            upsertTeamMatchesToFirestore(toBackfill, activeTeam).catch(err =>
              console.warn('Background Firestore backfill failed:', err)
            );
          }
        }
      } else {
        setMatches([]);
      }
    };

    fetchTeamRosterAndMatches();

    // Real-time Firestore listener so edits from Mac or external computer reflect immediately
    const unsubLiveMatches = subscribeToTeamMatchesFromFirestore(activeTeam, (liveCloudMatches) => {
      if (cancelled) return;
      const key = `team_matches_${activeTeam}`;
      const deletedIds = getDeletedMatchIdsForTeam(activeTeam);
      let currentLocal: Match[] = [];
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) currentLocal = parsed;
        }
      } catch {}

      const mergedLive = mergeMatchRecords(liveCloudMatches, currentLocal, deletedIds);
      const compConfig = getTeamCompetitionConfig(activeTeam);
      const reconciledLive = reconcileOfficialLeagueMatchesFromCalendar({
        teamName: activeTeam,
        competitionConfig: compConfig,
        existingMatches: mergedLive,
        deletedIds,
      });
      if (cancelled) return;
      setMatches(reconciledLive.nextMatches as Match[]);
      try {
        localStorage.setItem(key, JSON.stringify(reconciledLive.nextMatches));
      } catch {}
    });

    return () => {
      cancelled = true;
      unsubLiveMatches();
    };
  }, [selectedTeam, cloudReloadNonce]);

  // Reflect subsequent RFFM calendar updates into official matches idempotently without duplicating
  useEffect(() => {
    if (compVersion === 0) return;
    let cancelled = false;
    const activeTeam = selectedTeam;
    void (async () => {
      await hydrateCompetitionMatchesFromIndexedDb().catch(() => {});
      if (cancelled) return;
      const compConfig = getTeamCompetitionConfig(activeTeam);
      const deletedIds = getDeletedMatchIdsForTeam(activeTeam);
      const key = `team_matches_${activeTeam}`;
      const raw = localStorage.getItem(key);
      if (raw === null) {
        // Wait until initial fetchTeamRosterAndMatches completes cloud/db merge and initializes key
        return;
      }
      let baseMatches: Match[] = [];
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) baseMatches = parsed;
      } catch {}

      const reconciled = reconcileOfficialLeagueMatchesFromCalendar({
        teamName: activeTeam,
        competitionConfig: compConfig,
        existingMatches: baseMatches,
        deletedIds,
      });
      if (!reconciled.hasChanges || cancelled) return;

      const updatedList = reconciled.nextMatches as Match[];
      setMatches(updatedList);
      try {
        localStorage.setItem(key, JSON.stringify(updatedList));
      } catch {}
      try {
        for (const changedMatch of reconciled.changedMatches) {
          if (cancelled) return;
          const statsToSave = {
            ...(changedMatch.estadisticas || {}),
            lugar: changedMatch.lugar || changedMatch.estadisticas?.lugar || '',
          };
          await supabase.from('team_matches').upsert(
            {
              id: changedMatch.id,
              team: activeTeam,
              rival: changedMatch.rival,
              fecha: changedMatch.fecha,
              hora: changedMatch.hora,
              tipo: changedMatch.tipo,
              competicion: changedMatch.competicion,
              estado: changedMatch.estado,
              goles_favor: changedMatch.goles_favor ?? null,
              goles_contra: changedMatch.goles_contra ?? null,
              acta: changedMatch.acta ?? null,
              estadisticas: statsToSave,
            },
            { onConflict: 'id' }
          );
        }
      } catch (tableErr) {
        console.warn('Error persisting calendar update to local table store:', tableErr);
      }
      if (!cancelled && isFirebaseAuthReady() && reconciled.changedMatches.length > 0) {
        upsertTeamMatchesToFirestore(reconciled.changedMatches, activeTeam).catch(err =>
          console.warn('Firestore calendar update sync failed:', err)
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedTeam, compVersion]);

  const { displayedMatches, preAppOfficialMatches } = useMemo(() => {
    const manualMatches = matches.filter(
      (m) => m?.estadisticas?.rffm_meta?.source !== 'rffm_calendar'
    );
    const officialMatches = matches.filter(
      (m) => m?.estadisticas?.rffm_meta?.source === 'rffm_calendar'
    );

    const getMatchAppJornada = (m: Match): number | null => {
      const meta = (m.estadisticas as any)?.rffm_meta;
      const officialJ = Number(meta?.jornada || 0);
      if (typeof meta?.appJornada === 'number' && meta.appJornada > 0) {
        return meta.appJornada;
      }
      return resolveAppDisplayJornada(officialJ, {
        teamName: selectedTeam,
        temporadaId: meta?.temporadaId,
        competicionId: meta?.competicionId,
        grupoId: meta?.grupoId,
      });
    };

    const activeOfficial = officialMatches
      .filter((m) => getMatchAppJornada(m) !== null)
      .sort((a, b) => {
        const appA = getMatchAppJornada(a) || 0;
        const appB = getMatchAppJornada(b) || 0;
        if (appA !== appB) return appA - appB;
        return String(a.fecha || '').localeCompare(String(b.fecha || ''));
      });

    const preAppOfficial = officialMatches
      .filter((m) => getMatchAppJornada(m) === null)
      .sort((a, b) => {
        const jA = Number(a.estadisticas?.rffm_meta?.jornada || 0);
        const jB = Number(b.estadisticas?.rffm_meta?.jornada || 0);
        if (jA !== jB) return jA - jB;
        return String(a.fecha || '').localeCompare(String(b.fecha || ''));
      });

    return {
      displayedMatches: [...manualMatches, ...activeOfficial],
      preAppOfficialMatches: preAppOfficial,
    };
  }, [matches, selectedTeam]);

  // Sync modal form states when showActaModal is opened/selected
  useEffect(() => {
    if (showActaModal) {
      const existingStats = showActaModal.estadisticas;
      
      const initialPlayerStats = players.map(p => {
        const saved = existingStats?.jugadoras_stats?.find((s: any) => s.playerId === p.id);
        return {
          playerId: p.id,
          nombre: p.nombre,
          apellidos: p.apellidos,
          dorsal: p.dorsal,
          posicion: p.posicion,
          titular: saved ? saved.titular : false,
          suplente: saved ? saved.suplente : false,
          minutos: saved ? saved.minutos : 0,
          tarjetas_amarillas: saved ? saved.tarjetas_amarillas : 0,
          tarjetas_rojas: saved ? saved.tarjetas_rojas : 0,
          goles_metidos: saved ? saved.goles_metidos : 0,
          goles_encajados: saved ? saved.goles_encajados : 0,
          asistencias: saved ? (saved.asistencias || 0) : 0
        };
      });

      setMatchPlayerStats(initialPlayerStats);
      setSubstitutions(existingStats?.cambios || []);
    } else {
      setMatchPlayerStats([]);
      setSubstitutions([]);
    }
  }, [showActaModal?.id, players]);

  const handleConnectGoogleCloud = async () => {
    setCloudSyncing(true);
    const toastId = toast.loading('Conectando cuenta Google con Firebase Firestore...');
    try {
      await signInWithPopup(auth, googleProvider);
      setCloudReady(isFirebaseAuthReady());
      if (matches.length > 0 && isFirebaseAuthReady()) {
        await upsertTeamMatchesToFirestore(matches, selectedTeam);
      }
      setCloudReloadNonce(n => n + 1);
      toast.success('¡Nube Firebase conectada y partidos sincronizados!', { id: toastId });
    } catch (err: any) {
      console.error('Error conectando con Google/Firebase:', err);
      toast.error(err?.message || 'No se pudo conectar con Google Firebase.', { id: toastId });
    } finally {
      setCloudSyncing(false);
    }
  };

  const handleSavePostMatchFeedback = async (matchId: string, feedback: MatchPostFeedback) => {
    const now = Date.now();
    const targetId = sanitizeFirestoreId(matchId);
    const updated = matches.map(m => {
      if (sanitizeFirestoreId(m.id) === targetId || m.id === matchId) {
        return {
          ...m,
          estado: 'Finalizado' as const,
          _updatedAtMs: now,
          feedback_post_partido: feedback,
          estadisticas: {
            ...(m.estadisticas || {}),
            feedback_post_partido: feedback
          }
        };
      }
      return m;
    });

    const updatedMatch = updated.find(m => sanitizeFirestoreId(m.id) === targetId || m.id === matchId);
    if (updatedMatch) {
      setEditingMatch(prev => (prev && (prev.id === matchId || sanitizeFirestoreId(prev.id) === targetId) ? updatedMatch : prev));
      setShowActaModal(prev => (prev && (prev.id === matchId || sanitizeFirestoreId(prev.id) === targetId) ? updatedMatch : prev));
    }

    await saveMatches(updated, targetId);
    setShowFeedbackModalMatch(null);
  };

  const sanitizeMatchForStorage = (m: Match): Match => {
    const rawStats = m.estadisticas ? { ...m.estadisticas } : undefined;
    if (rawStats && Array.isArray(rawStats.jugadoras_stats)) {
      rawStats.jugadoras_stats = rawStats.jugadoras_stats.map((st: any) => {
        if (!st || typeof st !== 'object') return st;
        const { foto_url, ...rest } = st;
        if (typeof foto_url === 'string' && foto_url && !foto_url.startsWith('data:')) {
          return { ...rest, foto_url };
        }
        return rest;
      });
    }
    return {
      ...m,
      id: sanitizeFirestoreId(m.id),
      estadisticas: rawStats,
    };
  };

  const saveMatches = async (updated: Match[], targetMatchId?: string) => {
    if (targetMatchId) {
      removeDeletedMatchTombstone(selectedTeam, targetMatchId);
    }
    const normalizedUpdated = updated.map(sanitizeMatchForStorage);

    setMatches(normalizedUpdated);
    try {
      localStorage.setItem(`team_matches_${selectedTeam}`, JSON.stringify(normalizedUpdated));
    } catch (storageErr) {
      console.warn('Error saving team matches to localStorage (retrying after cleanup):', storageErr);
      try {
        localStorage.removeItem('ud_lapoveda_table_team_matches');
        localStorage.setItem(`team_matches_${selectedTeam}`, JSON.stringify(normalizedUpdated));
      } catch (retryErr) {
        console.error('Failed to persist matches in localStorage:', retryErr);
      }
    }
    window.dispatchEvent(new CustomEvent('lapoveda_matches_updated', { detail: { team: selectedTeam } }));

    // Sync to local/Supabase team_matches table
    try {
      const targetNorm = targetMatchId ? sanitizeFirestoreId(targetMatchId) : null;
      const matchesForDb = targetNorm
        ? normalizedUpdated.filter(m => m.id === targetNorm)
        : normalizedUpdated;

      for (const match of matchesForDb) {
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(match.id);
        const statsToSave = {
          ...(match.estadisticas || {}),
          convocatoria: match.convocatoria || match.estadisticas?.convocatoria || [],
          hora_citacion: match.hora_citacion || match.estadisticas?.hora_citacion || '',
          lugar: match.lugar || match.estadisticas?.lugar || '',
          equipacion: match.equipacion || match.estadisticas?.equipacion || '',
          observaciones: match.observaciones || match.estadisticas?.observaciones || '',
          mensaje_motivacional: match.mensaje_motivacional || match.estadisticas?.mensaje_motivacional || '',
          feedback_post_partido: match.feedback_post_partido || match.estadisticas?.feedback_post_partido || null
        };

        const payload = {
          team: selectedTeam,
          rival: match.rival,
          fecha: match.fecha,
          hora: match.hora,
          tipo: match.tipo,
          competicion: match.competicion,
          estado: match.estado,
          goles_favor: match.goles_favor ?? null,
          goles_contra: match.goles_contra ?? null,
          acta: match.acta ?? null,
          feedback_post_partido: match.feedback_post_partido || match.estadisticas?.feedback_post_partido || null,
          estadisticas: statsToSave
        };

        if (!isSupabaseConfigured || isUuid) {
          await supabase
            .from('team_matches')
            .upsert({ id: match.id, ...payload }, { onConflict: 'id' });
        } else {
          const { data, error } = await supabase
            .from('team_matches')
            .insert({ ...payload })
            .select();

          if (!error && data && data[0]) {
            match.id = data[0].id;
            setMatches([...normalizedUpdated]);
            try {
              localStorage.setItem(`team_matches_${selectedTeam}`, JSON.stringify(normalizedUpdated));
            } catch {}
          }
        }
      }
    } catch (err) {
      console.warn('Failed to sync team matches to table store:', err);
    }

    // Persist to Firebase Firestore when authenticated (non-blocking if cloud fails so local save is never lost)
    if (isFirebaseAuthReady()) {
      const targetNorm = targetMatchId ? sanitizeFirestoreId(targetMatchId) : null;
      const matchesForCloud = targetNorm
        ? normalizedUpdated.filter(m => m.id === targetNorm)
        : normalizedUpdated;
      try {
        await upsertTeamMatchesToFirestore(matchesForCloud, selectedTeam);
      } catch (cloudErr: any) {
        console.error('Error sincronizando con Firebase Firestore:', cloudErr);
        toast.warning('Cambios guardados en este dispositivo. No se pudo sincronizar con la nube Firebase.');
      }
    }
  };

  const handleSaveConvocatoria = async () => {
    if (!showConvocatoriaModal) return;

    const validPlayerIds = new Set(players.map(p => p.id));
    const cleanConv = selectedConvocadas.filter(id => validPlayerIds.has(id));
    const cleanConvSet = new Set(cleanConv.map(String));

    const targetNorm = sanitizeFirestoreId(showConvocatoriaModal.id);
    const updated = matches.map(m => {
      if (sanitizeFirestoreId(m.id) === targetNorm || m.id === showConvocatoriaModal.id) {
        // Prune any players from jugadoras_stats that are no longer in this convocatoria
        let updatedJugadorasStats = m.estadisticas?.jugadoras_stats;
        if (Array.isArray(updatedJugadorasStats) && updatedJugadorasStats.length > 0) {
          updatedJugadorasStats = updatedJugadorasStats.filter(st => cleanConvSet.has(String(st.playerId)));
        }

        const newStats = {
          ...(m.estadisticas || {}),
          convocatoria: cleanConv,
          jugadoras_stats: updatedJugadorasStats,
          hora_citacion: citacionHora,
          lugar: citacionLugar,
          equipacion: citacionEquipacion,
          observaciones: citacionNotas,
          mensaje_motivacional: citacionMensajeMotivacional
        };
        return {
          ...m,
          _updatedAtMs: Date.now(),
          convocatoria: cleanConv,
          hora_citacion: citacionHora,
          lugar: citacionLugar,
          equipacion: citacionEquipacion,
          observaciones: citacionNotas,
          mensaje_motivacional: citacionMensajeMotivacional,
          estadisticas: newStats
        };
      }
      return m;
    });

    await saveMatches(updated, targetNorm);
    toast.success('¡Convocatoria y datos del partido guardados correctamente!');
    setShowConvocatoriaModal(null);
  };

  const handleAddMatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.rival.trim()) {
      toast.error('El nombre del equipo rival es obligatorio');
      return;
    }

    const calculatedCitacion = formData.hora_citacion?.trim() || calculateDefaultCitacionHora(formData.hora);
    const defaultLugar = formData.lugar?.trim() || (formData.tipo === 'Local' ? 'Campo Municipal (Principal)' : `Campo Municipal del Rival (${formData.rival})`);
    const defaultEquip = formData.equipacion?.trim() || '1ª Equipación Oficial (Azul Marino, Blanco, Azul Turquesa) + Chándal';

    const initialFeedback: MatchPostFeedback | undefined = (formData.estado === 'Finalizado' && (formData.feedback_resumen?.trim() || formData.acta?.trim())) ? {
      valoracion_general: formData.feedback_valoracion || 'Muy Positivo',
      puntuacion_general: formData.feedback_valoracion === 'Excelente' ? 5 : formData.feedback_valoracion === 'Muy Positivo' ? 4 : 3,
      resumen_mister: formData.feedback_resumen?.trim() || formData.acta || '',
      fase_ofensiva: { valoracion: 4, aspectos_positivos: '', aspectos_a_mejorar: '' },
      fase_defensiva: { valoracion: 4, aspectos_positivos: '', aspectos_a_mejorar: '' },
      transiciones_y_abp: { valoracion: 3, comentarios: '' },
      actitud_y_competitividad: { valoracion: 4, comentarios: '' },
      puntos_clave_proximo_entrenamiento: formData.feedback_puntos_semana ? formData.feedback_puntos_semana.split('\n').map(s => s.replace(/^[•\-\*]\s*/, '').trim()).filter(Boolean) : [],
      jugadores_destacados: [],
      mensaje_vestuario: formData.feedback_mensaje_vestuario || '',
      fecha_registro: new Date().toLocaleDateString('es-ES'),
      autor: 'Cuerpo Técnico'
    } : undefined;

    const newMatch: Match = {
      id: crypto.randomUUID(),
      rival: formData.rival,
      fecha: formData.fecha,
      hora: formData.hora,
      tipo: formData.tipo,
      competicion: formData.competicion,
      estado: formData.estado,
      _updatedAtMs: Date.now(),
      hora_citacion: calculatedCitacion,
      lugar: defaultLugar,
      equipacion: defaultEquip,
      goles_favor: formData.estado === 'Finalizado' ? formData.goles_favor : undefined,
      goles_contra: formData.estado === 'Finalizado' ? formData.goles_contra : undefined,
      acta: formData.estado === 'Finalizado' ? formData.acta : undefined,
      feedback_post_partido: initialFeedback,
      estadisticas: {
        hora_citacion: calculatedCitacion,
        lugar: defaultLugar,
        equipacion: defaultEquip,
        feedback_post_partido: initialFeedback
      }
    };

    const updated = [newMatch, ...matches];
    await saveMatches(updated, newMatch.id);
    toast.success('Partido registrado en el calendario.');
    
    // Clear form
    setFormData({
      rival: '',
      fecha: new Date().toISOString().split('T')[0],
      hora: '10:00',
      hora_citacion: calculateDefaultCitacionHora('10:00'),
      tipo: 'Local',
      competicion: 'Liga',
      estado: 'Programado',
      lugar: '',
      equipacion: '1ª Equipación Oficial (Azul Marino, Blanco, Azul Turquesa) + Chándal',
      goles_favor: 0,
      goles_contra: 0,
      acta: '',
      feedback_resumen: '',
      feedback_valoracion: 'Muy Positivo',
      feedback_puntos_semana: '',
      feedback_mensaje_vestuario: ''
    });
    setShowAddForm(false);
  };

  const confirmDeleteMatch = async () => {
    if (!deletingMatch) return;
    if (!canDelete) {
      toast.error(DENY_DELETE_TOOLTIP);
      setDeletingMatch(null);
      return;
    }
    const { id, rival } = deletingMatch;

    const updated = matches.filter(m => m.id !== id && sanitizeFirestoreId(m.id) !== sanitizeFirestoreId(id));
    setMatches(updated);
    localStorage.setItem(`team_matches_${selectedTeam}`, JSON.stringify(updated));
    window.dispatchEvent(new CustomEvent('lapoveda_matches_updated', { detail: { team: selectedTeam } }));

    // Synchronize deletion via soft-delete tombstone ("marca de baja") without physically deleting historical records
    try {
      await deleteTeamMatchFromFirestore(id, selectedTeam);
    } catch (err) {
      console.warn('Failed to mark match as deleted in Firestore:', err);
    }

    setDeletingMatch(null);
    toast.success(`Partido contra ${rival} dado de baja en el calendario (histórico conservado).`);
  };

  const handleSaveActa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!showActaModal) return;

    const gf = Number(showActaModal.goles_favor ?? 0);
    const gc = Number(showActaModal.goles_contra ?? 0);
    const targetNorm = sanitizeFirestoreId(showActaModal.id);

    const updated = matches.map(m => {
      if (sanitizeFirestoreId(m.id) === targetNorm || m.id === showActaModal.id) {
        const preservedFeedback = showActaModal.feedback_post_partido || m.feedback_post_partido || m.estadisticas?.feedback_post_partido;
        return {
          ...m,
          estado: 'Finalizado' as const,
          _updatedAtMs: Date.now(),
          goles_favor: gf,
          goles_contra: gc,
          acta: showActaModal.acta || '',
          feedback_post_partido: preservedFeedback,
          estadisticas: {
            ...(m.estadisticas || {}),
            jugadoras_stats: matchPlayerStats,
            cambios: substitutions,
            feedback_post_partido: preservedFeedback,
            totales_equipo: {
              ...(m.estadisticas?.totales_equipo || {}),
              goles_favor: gf,
              goles_contra: gc
            }
          }
        };
      }
      return m;
    });

    await saveMatches(updated, targetNorm);
    toast.success('Resultado, Acta y Estadísticas del partido actualizados correctamente.');
    setShowActaModal(null);
  };

  const handleOpenEditModal = (match: Match) => {
    const hydrated = withResolvedRffmScore(match);
    const defaultCitacion = hydrated.hora_citacion || hydrated.estadisticas?.hora_citacion || calculateDefaultCitacionHora(hydrated.hora);
    setEditingMatch({
      ...hydrated,
      lugar: hydrated.lugar || hydrated.estadisticas?.lugar || '',
      hora_citacion: defaultCitacion,
      equipacion: hydrated.equipacion || hydrated.estadisticas?.equipacion || '',
      observaciones: hydrated.observaciones || hydrated.estadisticas?.observaciones || ''
    });
  };

  const handleSaveEditMatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingMatch) return;

    if (!editingMatch.rival.trim()) {
      toast.error('El nombre del equipo rival es obligatorio');
      return;
    }

    const targetId = sanitizeFirestoreId(editingMatch.id);
    const latestExisting = matches.find(
      m => sanitizeFirestoreId(m.id) === targetId || m.id === editingMatch.id
    );
    const preservedFeedback =
      editingMatch.feedback_post_partido ||
      latestExisting?.feedback_post_partido ||
      latestExisting?.estadisticas?.feedback_post_partido;

    const gf = editingMatch.estado === 'Finalizado' ? Number(editingMatch.goles_favor ?? 0) : undefined;
    const gc = editingMatch.estado === 'Finalizado' ? Number(editingMatch.goles_contra ?? 0) : undefined;

    const existingRffmMeta = (latestExisting?.estadisticas as any)?.rffm_meta || (editingMatch.estadisticas as any)?.rffm_meta;
    let nextRffmMeta = existingRffmMeta;
    if (existingRffmMeta?.source === 'rffm_calendar') {
      const trackedFields = new Set<string>(
        Array.isArray(existingRffmMeta.manualEditedFields) ? existingRffmMeta.manualEditedFields : []
      );
      if (latestExisting) {
        if (String(editingMatch.fecha || '') !== String(latestExisting.fecha || '')) trackedFields.add('fecha');
        if (String(editingMatch.hora || '') !== String(latestExisting.hora || '')) trackedFields.add('hora');
        if (String(editingMatch.rival || '').trim() !== String(latestExisting.rival || '').trim()) trackedFields.add('rival');
        if (String(editingMatch.tipo || '') !== String(latestExisting.tipo || '')) trackedFields.add('tipo');
        if (
          String(editingMatch.lugar || '').trim() !==
          String(latestExisting.lugar || latestExisting.estadisticas?.lugar || '').trim()
        ) {
          trackedFields.add('lugar');
        }
      }
      nextRffmMeta = {
        ...existingRffmMeta,
        ...(trackedFields.size > 0 ? { manualEditedFields: Array.from(trackedFields) } : {}),
      };
    }

    const updatedStats: Record<string, any> = {
      ...(latestExisting?.estadisticas || {}),
      ...(editingMatch.estadisticas || {}),
      ...(nextRffmMeta ? { rffm_meta: nextRffmMeta } : {}),
      lugar: editingMatch.lugar || '',
      hora_citacion: editingMatch.hora_citacion || '',
      equipacion: editingMatch.equipacion || '',
      observaciones: editingMatch.observaciones || '',
      feedback_post_partido: preservedFeedback,
      totales_equipo: {
        ...(latestExisting?.estadisticas?.totales_equipo || {}),
        ...(editingMatch.estadisticas?.totales_equipo || {}),
        goles_favor: gf ?? 0,
        goles_contra: gc ?? 0
      }
    };

    const updatedMatch: Match = {
      ...editingMatch,
      fecha: String(editingMatch.fecha || '').trim() || 'Pendiente',
      hora: String(editingMatch.hora || '').trim(),
      _updatedAtMs: Date.now(),
      feedback_post_partido: preservedFeedback,
      goles_favor: gf,
      goles_contra: gc,
      acta: editingMatch.estado === 'Finalizado' ? (editingMatch.acta ?? '') : undefined,
      estadisticas: updatedStats
    };

    const existsInMatches = matches.some(m => sanitizeFirestoreId(m.id) === targetId || m.id === editingMatch.id);
    const updated = existsInMatches
      ? matches.map(m => (sanitizeFirestoreId(m.id) === targetId || m.id === editingMatch.id ? updatedMatch : m))
      : [updatedMatch, ...matches];

    await saveMatches(updated, targetId);
    toast.success(`¡Partido contra ${editingMatch.rival} modificado y guardado correctamente!`);
    setEditingMatch(null);
  };

  const handleSaveStatsTracker = async (updatedMatch: Match) => {
    const targetId = sanitizeFirestoreId(updatedMatch.id);
    const stampedMatch: Match = {
      ...updatedMatch,
      id: targetId,
      _updatedAtMs: Date.now(),
    };
    const existsInMatches = matches.some(m => sanitizeFirestoreId(m.id) === targetId || m.id === updatedMatch.id);
    const updated = existsInMatches
      ? matches.map(m => (sanitizeFirestoreId(m.id) === targetId || m.id === updatedMatch.id ? stampedMatch : m))
      : [stampedMatch, ...matches];
    await saveMatches(updated, targetId);
    window.dispatchEvent(new CustomEvent('lapoveda_matches_updated', { detail: { match: stampedMatch } }));
  };

  return (
    <div className="space-y-6">
      {/* Cloud Sync Status Banner */}
      <div className={`flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 px-4 py-2.5 rounded-2xl border text-xs ${
        cloudReady
          ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-300'
          : 'bg-cyan-950/30 border-cyan-500/30 text-cyan-200'
      }`}>
        <div className="flex items-center gap-2 font-semibold">
          <span className={`w-2 h-2 rounded-full ${cloudReady ? 'bg-emerald-400' : 'bg-amber-400'}`} />
          {cloudReady ? (
            <span>Nube Firebase Firestore conectada ({auth.currentUser?.email}) — Partidos, estadísticas y feedback sincronizados.</span>
          ) : (
            <span>Guardado local activo • Conecta tu cuenta Google para sincronizar partidos, estadísticas y feedback en Firebase Firestore.</span>
          )}
        </div>
        {!cloudReady && (
          <Button
            type="button"
            onClick={handleConnectGoogleCloud}
            disabled={cloudSyncing}
            className="h-8 px-3 text-[11px] font-black uppercase bg-white hover:bg-slate-100 text-slate-950 rounded-xl cursor-pointer shrink-0"
          >
            {cloudSyncing ? 'Conectando...' : 'Conectar Google Firebase'}
          </Button>
        )}
      </div>

      {/* Selector & Add */}
      <div className="flex flex-col sm:flex-row gap-4 items-center justify-between bg-slate-900/60 border border-slate-900 p-4 rounded-2xl">
        <div className="w-full sm:w-auto flex flex-col gap-1.5">
          <label className="text-xs text-white font-black uppercase tracking-wider">Equipo Activo</label>
          <select 
            value={selectedTeam} 
            onChange={(e) => setSelectedTeam(e.target.value)}
            className="bg-slate-950 text-white font-bold text-sm border border-slate-800 rounded-xl px-4 py-2 focus:outline-none focus:border-blue-500 transition-all cursor-pointer"
          >
            {CLUB_TEAMS.map(team => (
              <option key={team} value={team}>{team}</option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          {currentConfig.urlClasificacion && (
            <a
              href={currentConfig.urlClasificacion}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-black uppercase tracking-wider bg-gradient-to-r from-emerald-600 via-teal-600 to-emerald-700 hover:from-emerald-500 hover:to-teal-500 text-white flex items-center justify-center gap-2 h-10 px-4 rounded-xl cursor-pointer shadow-lg shadow-emerald-950/40 border border-emerald-400/40"
              title={`Ver Clasificación Oficial en Web RFFM (${currentConfig.categoryName})`}
            >
              <Trophy className="w-4 h-4 text-amber-300" />
              <span>Clasificación RFFM ({currentConfig.categoryName.length > 22 ? currentConfig.categoryName.substring(0, 22) + '...' : currentConfig.categoryName}) ↗</span>
            </a>
          )}

          <Button 
            onClick={() => setShowCompModal(true)}
            className="text-xs font-black uppercase tracking-wider bg-gradient-to-r from-cyan-900/60 to-blue-900/60 hover:from-cyan-800/80 hover:to-blue-800/80 border border-cyan-500/40 text-cyan-300 flex items-center justify-center gap-2 h-10 px-4 rounded-xl cursor-pointer shadow-md"
            title="Configurar URLs de resultados, clasificaciones y rivales para este equipo"
          >
            <Globe className="w-4 h-4 text-cyan-400" />
            <span>Competición & URLs RFFM</span>
          </Button>

          <Button 
            onClick={() => {
              setCrestModalTargetRival('');
              setShowRivalCrestsModal(true);
            }}
            className="text-xs font-black uppercase tracking-wider bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 flex items-center justify-center gap-2 h-10 px-4 rounded-xl cursor-pointer shadow-md"
            title="Administrar o subir escudos de los equipos rivales"
          >
            <Shield className="w-4 h-4 text-amber-400" />
            <span>Escudos Rivales</span>
          </Button>

          <Button 
            onClick={() => {
              const nextMatch =
                displayedMatches.find(m => m.estado === 'Programado') ||
                displayedMatches[0] ||
                matches[0] ||
                null;
              setShowMatchdayPosterModal(nextMatch);
            }}
            className="text-xs font-black uppercase tracking-wider bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white flex items-center justify-center gap-2 h-10 px-4 rounded-xl cursor-pointer shadow-lg shadow-blue-600/25"
            title="Abrir y generar el Cartel Oficial MATCHDAY del partido de fútbol"
          >
            <Trophy className="w-4 h-4 text-amber-300" />
            <span>Cartel de Partido (Matchday)</span>
          </Button>

          <Button 
            onClick={() => handleOpenPlanPartidoModal(null)}
            className="text-xs font-bold uppercase tracking-wider bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 flex items-center justify-center gap-2 h-10 px-4 rounded-xl cursor-pointer"
          >
            <Presentation className="w-4 h-4 text-amber-400" />
            <span>Plan de Partido (IA Táctica)</span>
          </Button>

          <Button 
            onClick={() => setShowAddForm(!showAddForm)}
            className="text-xs font-bold uppercase tracking-wider bg-blue-600 hover:bg-blue-500 flex items-center justify-center gap-2 h-10 px-4 rounded-xl cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Programar Partido</span>
          </Button>
        </div>
      </div>

      {/* Add Match Form */}
      {showAddForm && (
        <form onSubmit={handleAddMatch} className="bg-slate-900/40 border border-slate-900 p-6 rounded-2xl space-y-4 animate-in slide-in-from-top duration-200">
          <h4 className="text-sm font-extrabold uppercase text-white tracking-wide flex items-center gap-2 mb-4">
            <Trophy className="w-4 h-4 text-blue-500" />
            <span>Detalles del próximo partido</span>
          </h4>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-slate-200 uppercase tracking-wider">Equipo Rival *</label>
                <button
                  type="button"
                  onClick={() => {
                    setCrestModalTargetRival(formData.rival);
                    setShowRivalCrestsModal(true);
                  }}
                  className="text-[10px] text-cyan-400 hover:text-cyan-300 font-bold hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <Upload className="w-3 h-3" />
                  <span>Subir/Cambiar Escudo</span>
                </button>
              </div>
              <div className="flex items-center gap-2 mt-1">
                {formData.rival && (
                  <RivalBadge 
                    rivalName={formData.rival} 
                    size="sm" 
                    onUploadClick={() => {
                      setCrestModalTargetRival(formData.rival);
                      setShowRivalCrestsModal(true);
                    }}
                  />
                )}
                <div className="flex-1 space-y-1.5">
                  <select
                    value={
                      currentRivals.find(r => 
                        !r.isMyTeam && (
                          r.shortName.toLowerCase() === formData.rival.toLowerCase() ||
                          r.name.toLowerCase() === formData.rival.toLowerCase()
                        )
                      )?.id || (formData.rival ? 'custom' : '')
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === 'custom') {
                        // Keep current input
                      } else if (val) {
                        const found = currentRivals.find(r => r.id === val);
                        if (found) setFormData({ ...formData, rival: found.shortName });
                      }
                    }}
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2 text-xs text-white focus:outline-none focus:border-blue-500 font-bold cursor-pointer"
                  >
                    <option value="">-- Seleccionar Rival ({currentConfig.categoryName}) --</option>
                    <optgroup label={`🏆 Rivales Oficiales (${currentConfig.categoryName})`}>
                      {currentRivals.filter(r => !r.isMyTeam).map(r => (
                        <option key={r.id} value={r.id}>{r.shortName} — {r.name}</option>
                      ))}
                    </optgroup>
                    <optgroup label="⚡ Otro / Amistoso">
                      <option value="custom">✏️ Escribir otro rival manualmente...</option>
                    </optgroup>
                  </select>
                  <input 
                    type="text" 
                    required
                    value={formData.rival}
                    onChange={(e) => setFormData({...formData, rival: e.target.value})}
                    className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-2 text-xs text-white focus:outline-none focus:border-blue-500 transition-all font-semibold"
                    placeholder="O escribe el nombre del rival..."
                  />
                </div>
              </div>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-200 uppercase tracking-wider">Fecha</label>
              <input 
                type="date" 
                required
                value={formData.fecha}
                onChange={(e) => setFormData({...formData, fecha: e.target.value})}
                className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1"
              />
            </div>

            <div>
              <label className="text-xs font-bold text-slate-200 uppercase tracking-wider">Hora del Partido *</label>
              <input 
                type="time" 
                required
                value={formData.hora}
                onChange={(e) => {
                  const newHora = e.target.value;
                  setFormData({
                    ...formData,
                    hora: newHora,
                    hora_citacion: calculateDefaultCitacionHora(newHora)
                  });
                }}
                className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1 font-semibold"
              />
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-slate-200 uppercase tracking-wider">Hora de Citación</label>
                <span className="text-[10px] text-blue-400 font-extrabold bg-blue-500/10 border border-blue-500/20 px-1.5 py-0.5 rounded-md">
                  Auto 1h 15m antes
                </span>
              </div>
              <input 
                type="text" 
                value={formData.hora_citacion}
                onChange={(e) => setFormData({...formData, hora_citacion: e.target.value})}
                className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1 font-semibold"
                placeholder="Ej. 08:45 h (1h 15m antes)"
              />
            </div>

            <div>
              <label className="text-xs font-bold text-slate-200 uppercase tracking-wider">Localía</label>
              <select 
                value={formData.tipo}
                onChange={(e) => setFormData({...formData, tipo: e.target.value as any})}
                className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1 font-semibold cursor-pointer"
              >
                <option value="Local">Local (Gestión global de equipo)</option>
                <option value="Visitante">Visitante (Fuera)</option>
              </select>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-200 uppercase tracking-wider">Competición</label>
              <select 
                value={formData.competicion}
                onChange={(e) => setFormData({...formData, competicion: e.target.value as any})}
                className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1 font-semibold cursor-pointer"
              >
                <option value="Liga">Liga</option>
                <option value="Copa">Copa</option>
                <option value="Amistoso">Amistoso</option>
              </select>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-200 uppercase tracking-wider">Estado Inicial</label>
              <select 
                value={formData.estado}
                onChange={(e) => setFormData({...formData, estado: e.target.value as any})}
                className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1 font-semibold cursor-pointer"
              >
                <option value="Programado">Programado</option>
                <option value="Finalizado">Finalizado / Ya jugado</option>
              </select>
            </div>
          </div>

          {formData.estado === 'Finalizado' && (
            <div className="space-y-4 border-t border-slate-800 pt-5 animate-in fade-in duration-200">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-purple-500/20 border border-purple-500/30 flex items-center justify-center text-purple-300">
                    <MessageSquareQuote className="w-4 h-4" />
                  </div>
                  <div>
                    <h5 className="text-xs font-black uppercase text-white tracking-wider">
                      Espacio de Feedback Técnico Post-Partido
                    </h5>
                    <p className="text-[11px] text-slate-400">
                      Evaluación del encuentro, sensaciones del cuerpo técnico y plan para la semana
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const gf = formData.goles_favor;
                    const gc = formData.goles_contra;
                    if (gf > gc) {
                      setFormData({
                        ...formData,
                        acta: `Victoria por ${gf}-${gc} frente a ${formData.rival || 'el rival'}. Gran trabajo en presión y efectividad.`,
                        feedback_valoracion: 'Muy Positivo',
                        feedback_resumen: `Victoria ${gf}-${gc} frente a ${formData.rival || 'el rival'}. El equipo mostró solidez, compromiso colectivo y buena efectividad en las áreas.`,
                        feedback_puntos_semana: `• Salida limpia de balón ante presión alta rival\n• Finalización rápida en transiciones 3 contra 2\n• Defensa en zona de córners y faltas`,
                        feedback_mensaje_vestuario: `👏 ¡ENHORABUENA EQUIPO! Gran trabajo de todos hoy en el partido contra ${formData.rival || 'el rival'}. Orgullo de vuestro esfuerzo, actitud y ganas de competir. ¡A seguir trabajando con ganas! 💪⚽`
                      });
                    } else if (gf === gc) {
                      setFormData({
                        ...formData,
                        acta: `Empate ${gf}-${gc} muy disputado ante ${formData.rival || 'el rival'}.`,
                        feedback_valoracion: 'Ajustado',
                        feedback_resumen: `Empate trabajado (${gf}-${gc}) frente a ${formData.rival || 'el rival'}. Partido muy disputado donde supimos competir y sobreponernos a fases difíciles.`,
                        feedback_puntos_semana: `• Precisión del último pase en el área\n• Ajuste de marcas en la presión de inicio\n• Conservación de la posesión bajo presión`,
                        feedback_mensaje_vestuario: `Buen punto trabajado hoy chicos/as contra ${formData.rival || 'el rival'}. Nos vaciamos en el campo y demostramos que no nos rendimos nunca. Toca corregir detalles esta semana. ¡A tope! ⚽🔥`
                      });
                    } else {
                      setFormData({
                        ...formData,
                        acta: `Derrota ${gf}-${gc} ante ${formData.rival || 'el rival'}. Partido exigente de aprendizaje.`,
                        feedback_valoracion: 'Exigente',
                        feedback_resumen: `Partido de gran aprendizaje y exigencia frente a ${formData.rival || 'el rival'} (${gf}-${gc}). Nos sirve de referencia para ver en qué detalles debemos incidir durante la semana.`,
                        feedback_puntos_semana: `• Comunicación y distancias entre líneas en fase defensiva\n• Temporización y duelos 1 contra 1\n• Salida rápida y apoyos de emergencia`,
                        feedback_mensaje_vestuario: `Ánimo a todo el equipo tras el partido de hoy contra ${formData.rival || 'el rival'}. De estos partidos es de donde más se aprende. Cabeza alta, a seguir trabajando con ilusión en los entrenos. ¡Juntos siempre! 💙⚽`
                      });
                    }
                    toast.success('Sugerencia técnica autocompletada con IA Táctica');
                  }}
                  className="px-3 py-1.5 rounded-xl bg-purple-500/20 hover:bg-purple-500/30 border border-purple-500/40 text-purple-300 hover:text-white text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow-sm"
                >
                  <Sparkles className="w-3.5 h-3.5 text-purple-300" />
                  <span>Autocompletar con IA Táctica</span>
                </button>
              </div>

              {/* Goles y Valoración General */}
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4 bg-slate-950/60 p-4 rounded-2xl border border-slate-850">
                <div>
                  <label className="text-xs font-bold text-slate-200 uppercase tracking-wider block mb-1">Goles a Favor</label>
                  <input 
                    type="number" 
                    min="0"
                    value={formData.goles_favor}
                    onChange={(e) => setFormData({...formData, goles_favor: parseInt(e.target.value) || 0})}
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all font-bold"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-200 uppercase tracking-wider block mb-1">Goles en Contra</label>
                  <input 
                    type="number" 
                    min="0"
                    value={formData.goles_contra}
                    onChange={(e) => setFormData({...formData, goles_contra: parseInt(e.target.value) || 0})}
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all font-bold"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="text-xs font-bold text-slate-200 uppercase tracking-wider block mb-1">Valoración Global del Encuentro</label>
                  <select
                    value={formData.feedback_valoracion}
                    onChange={(e) => setFormData({...formData, feedback_valoracion: e.target.value as any})}
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-purple-500 transition-all font-semibold cursor-pointer"
                  >
                    <option value="Excelente">🌟 Excelente (Gran partido en todas las fases)</option>
                    <option value="Muy Positivo">🟢 Muy Positivo (Objetivos cumplidos con buena dinámica)</option>
                    <option value="Ajustado">🟡 Ajustado (Partido disputado con aspectos a corregir)</option>
                    <option value="A Mejorar">🟠 A Mejorar (Por debajo de nuestro nivel habitual)</option>
                    <option value="Exigente">🔴 Exigente (Duelo muy complicado con alto aprendizaje)</option>
                  </select>
                </div>
              </div>

              {/* Balance del Míster */}
              <div>
                <label className="text-xs font-bold text-slate-200 uppercase tracking-wider block mb-1">
                  Balance & Conclusiones Técnicas del Míster
                </label>
                <textarea 
                  value={formData.feedback_resumen}
                  onChange={(e) => setFormData({...formData, feedback_resumen: e.target.value, acta: e.target.value})}
                  className="w-full bg-slate-950 border border-slate-800 hover:border-slate-700 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-purple-500 transition-all h-20 leading-relaxed"
                  placeholder="Describe cómo se desarrolló el partido, aspectos clave del juego colectivo y sensaciones del cuerpo técnico..."
                />
              </div>

              {/* Puntos para la semana y Mensaje al vestuario */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-bold text-slate-200 uppercase tracking-wider block mb-1">
                    🎯 Objetivos a Trabajar en los Entrenamientos
                  </label>
                  <textarea
                    value={formData.feedback_puntos_semana}
                    onChange={(e) => setFormData({...formData, feedback_puntos_semana: e.target.value})}
                    rows={3}
                    className="w-full bg-slate-950 border border-slate-800 hover:border-slate-700 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-purple-500"
                    placeholder="• Salida de balón ante presión alta&#10;• Transiciones defensivas y repliegue&#10;• Concentración en córners y faltas"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-200 uppercase tracking-wider block mb-1">
                    💬 Mensaje para el Vestuario / Chat WhatsApp
                  </label>
                  <textarea
                    value={formData.feedback_mensaje_vestuario}
                    onChange={(e) => setFormData({...formData, feedback_mensaje_vestuario: e.target.value})}
                    rows={3}
                    className="w-full bg-slate-950 border border-slate-800 hover:border-slate-700 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-purple-500"
                    placeholder="Palabras de refuerzo positivo, reconocimiento del esfuerzo y motivación para los jugadores y familias..."
                  />
                </div>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button 
              type="button" 
              variant="outline" 
              onClick={() => setShowAddForm(false)}
              className="text-xs border-slate-800 text-slate-300"
            >
              Cancelar
            </Button>
            <Button 
              type="submit" 
              className="text-xs bg-blue-600 hover:bg-blue-500 text-white"
            >
              Añadir Partido
            </Button>
          </div>
        </form>
      )}

      {/* Fixtures List */}
      {(() => {
        const renderMatchCard = (
          match: Match,
          options: { isPreAppHistorical?: boolean } = {}
        ) => {
          const { isPreAppHistorical = false } = options;
          const rffmMeta = (match.estadisticas as any)?.rffm_meta;
          const isRffmOfficial = rffmMeta?.source === 'rffm_calendar';
          const officialJornada = Number(rffmMeta?.jornada || 0);
          const appJornada = isRffmOfficial
            ? typeof rffmMeta?.appJornada === 'number' && rffmMeta.appJornada > 0
              ? rffmMeta.appJornada
              : resolveAppDisplayJornada(officialJornada, {
                  teamName: selectedTeam,
                  temporadaId: rffmMeta?.temporadaId,
                  competicionId: rffmMeta?.competicionId,
                  grupoId: rffmMeta?.grupoId,
                })
            : null;
          const manualFields = new Set(
            Array.isArray(rffmMeta?.manualEditedFields) ? rffmMeta.manualEditedFields : []
          );
          const isLocalTeam = match.tipo === 'Local';
          const ourNameFallback = rffmMeta?.ourRffmTeamName || 'Gestión global de equipo';
          const useRffmTeamNames =
            isRffmOfficial && !manualFields.has('rival') && !manualFields.has('tipo');
          const homeName = useRffmTeamNames
            ? rffmMeta.localTeamName || (isLocalTeam ? ourNameFallback : match.rival)
            : isLocalTeam
            ? (isRffmOfficial ? ourNameFallback : 'Gestión global de equipo')
            : match.rival;
          const awayName = useRffmTeamNames
            ? rffmMeta.visitanteTeamName || (isLocalTeam ? match.rival : ourNameFallback)
            : isLocalTeam
            ? match.rival
            : (isRffmOfficial ? ourNameFallback : 'Gestión global de equipo');
          const formattedFecha = isRffmOfficial ? formatMatchDateDisplay(match.fecha) : match.fecha;
          const formattedHora = match.hora ? `${match.hora} h` : isRffmOfficial ? 'Hora N/D' : '';

          const hasCoachScore =
            match.estado === 'Finalizado' ||
            (match.goles_favor !== undefined && match.goles_favor !== null) ||
            (match.goles_contra !== undefined && match.goles_contra !== null);
          const resolvedRffmScore =
            !hasCoachScore && isRffmOfficial
              ? resolveOfficialMatchScore(match, currentConfig.matches)
              : null;
          const hasScore = hasCoachScore || resolvedRffmScore !== null;
          const homeGoals = hasCoachScore
            ? isLocalTeam
              ? (match.goles_favor ?? 0)
              : (match.goles_contra ?? 0)
            : (resolvedRffmScore?.homeGoals ?? 0);
          const awayGoals = hasCoachScore
            ? isLocalTeam
              ? (match.goles_contra ?? 0)
              : (match.goles_favor ?? 0)
            : (resolvedRffmScore?.awayGoals ?? 0);
          const federatedActa = findFederatedActaForMatch(match);

          const homeCrestUrl = isRffmOfficial
            ? isLocalTeam
              ? rffmMeta?.escudoLocal
              : manualFields.has('rival')
              ? undefined
              : rffmMeta?.escudoLocal
            : undefined;
          const awayCrestUrl = isRffmOfficial
            ? !isLocalTeam
              ? rffmMeta?.escudoVisitante
              : manualFields.has('rival')
              ? undefined
              : rffmMeta?.escudoVisitante
            : undefined;

          return (
            <div
              key={match.id}
              className={`bg-slate-900/50 rounded-3xl p-5 flex flex-col justify-between transition-all gap-4 shadow-lg shadow-black/20 border ${
                isRffmOfficial && !isPreAppHistorical
                  ? isLocalTeam
                    ? 'border-emerald-500/30 hover:border-emerald-400/50'
                    : 'border-sky-500/30 hover:border-sky-400/50'
                  : 'border-slate-800/80 hover:border-slate-700'
              }`}
            >
              {/* Header info */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`text-[11px] font-black uppercase px-3 py-1 rounded-xl border shadow-sm tracking-wider ${
                      match.competicion === 'Liga'
                        ? 'bg-blue-600/30 text-white border-blue-400/50 shadow-blue-950/40'
                        : match.competicion === 'Copa'
                        ? 'bg-amber-600/30 text-white border-amber-400/50 shadow-amber-950/40'
                        : 'bg-slate-800 text-white border-slate-500/60 shadow-slate-950/40'
                    }`}
                  >
                    {match.competicion}
                  </span>

                  {isRffmOfficial && isPreAppHistorical && officialJornada > 0 ? (
                    <span className="text-[11px] font-black uppercase px-2.5 py-1 rounded-xl bg-amber-500/20 text-amber-300 border border-amber-400/40 tracking-wider">
                      J{officialJornada} RFFM
                    </span>
                  ) : isRffmOfficial && appJornada !== null ? (
                    <span
                      className="text-[11px] font-black uppercase px-2.5 py-1 rounded-xl bg-amber-500/20 text-amber-300 border border-amber-400/40 tracking-wider"
                      title={
                        officialJornada && officialJornada !== appJornada
                          ? `Jornada ${appJornada} de la app (Jornada ${officialJornada} oficial RFFM)`
                          : `Jornada ${appJornada}`
                      }
                    >
                      J{appJornada}
                    </span>
                  ) : null}

                  {isRffmOfficial ? (
                    <span
                      className={`text-[11px] font-black uppercase px-2.5 py-1 rounded-xl border tracking-wider ${
                        isLocalTeam
                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/50'
                          : 'bg-sky-500/20 text-sky-300 border-sky-400/50'
                      }`}
                    >
                      {isLocalTeam ? 'LOCAL' : 'VISITANTE'}
                    </span>
                  ) : null}
                </div>

                <span className="text-xs text-white font-extrabold flex items-center gap-1.5 bg-slate-950/90 border border-slate-750 px-3 py-1 rounded-xl shadow-sm">
                  <CalendarDays className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                  <span className="text-white tracking-wide">
                    {formattedFecha}
                    {formattedHora ? ` • ${formattedHora}` : ''}
                  </span>
                </span>
              </div>

              {/* Main match score screen */}
              <div className="flex items-center justify-around py-2 gap-2">
                {/* Home Team */}
                <div className="flex flex-col items-center gap-1.5 w-1/3 text-center">
                  {isRffmOfficial ? (
                    <OfficialTeamCrest crestUrl={homeCrestUrl} teamName={homeName} />
                  ) : match.tipo === 'Local' ? (
                    <div className="w-10 h-10 bg-white p-1 rounded-xl flex items-center justify-center shadow-lg">
                      <UDLaPovedaLogo className="w-full h-full" />
                    </div>
                  ) : (
                    <RivalBadge
                      rivalName={match.rival}
                      size="md"
                      onUploadClick={() => {
                        setCrestModalTargetRival(match.rival);
                        setShowRivalCrestsModal(true);
                      }}
                    />
                  )}
                  <span className="font-extrabold text-white text-[11px] sm:text-xs uppercase leading-tight line-clamp-2 max-w-full">
                    {homeName}
                  </span>
                </div>

                {/* SCORE BOARD */}
                <MatchScoreCenter
                  hasScore={hasScore}
                  homeGoals={homeGoals}
                  awayGoals={awayGoals}
                  isPendingBadge={hasCoachScore && match.estado !== 'Finalizado'}
                  emptyLabel={isPreAppHistorical ? 'Sin resultado' : 'VS'}
                  venueLabel={
                    isRffmOfficial
                      ? match.lugar ||
                        rffmMeta?.campo ||
                        (isLocalTeam ? 'Campo Local' : 'Campo Visitante')
                      : match.lugar || (match.tipo === 'Local' ? 'Campo Local' : 'Campo Rival')
                  }
                />

                {/* Away Team */}
                <div className="flex flex-col items-center gap-1.5 w-1/3 text-center">
                  {isRffmOfficial ? (
                    <OfficialTeamCrest crestUrl={awayCrestUrl} teamName={awayName} />
                  ) : match.tipo === 'Local' ? (
                    <RivalBadge
                      rivalName={match.rival}
                      size="md"
                      onUploadClick={() => {
                        setCrestModalTargetRival(match.rival);
                        setShowRivalCrestsModal(true);
                      }}
                    />
                  ) : (
                    <div className="w-10 h-10 bg-white p-1 rounded-xl flex items-center justify-center shadow-lg">
                      <UDLaPovedaLogo className="w-full h-full" />
                    </div>
                  )}
                  <span className="font-extrabold text-white text-[11px] sm:text-xs uppercase leading-tight line-clamp-2 max-w-full">
                    {awayName}
                  </span>
                </div>
              </div>

              {/* Post-Match Feedback Snapshot Banner */}
              {match.feedback_post_partido && (
                <div className="bg-purple-950/20 border border-purple-500/20 rounded-2xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
                  <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded-lg bg-purple-500/20 border border-purple-500/30 flex items-center justify-center text-purple-300 shrink-0">
                      <MessageSquareQuote className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-black uppercase text-purple-300 tracking-wider">
                          Feedback Post-Partido:
                        </span>
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-200">
                          {match.feedback_post_partido.valoracion_general}
                        </span>
                        <span className="text-[10px] text-amber-300 font-bold flex items-center">
                          {'★'.repeat(match.feedback_post_partido.puntuacion_general || 4)}
                        </span>
                      </div>
                      {match.feedback_post_partido.resumen_mister && (
                        <p className="text-[11px] text-slate-300 italic truncate max-w-md mt-0.5">
                          "{match.feedback_post_partido.resumen_mister}"
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                    <button
                      type="button"
                      onClick={() => setShowFeedbackModalMatch(withResolvedRffmScore(match))}
                      className="text-[11px] font-bold text-purple-300 hover:text-white underline cursor-pointer"
                    >
                      Ver Completo
                    </button>
                  </div>
                </div>
              )}

              {/* RFFM origin summary bar when official match */}
              {isRffmOfficial && (
                <div className="border-t border-slate-800/70 pt-2 flex items-center justify-between gap-2 text-[10.5px]">
                  <span className="font-bold uppercase tracking-wider text-slate-400">
                    {isPreAppHistorical
                      ? `Calendario Oficial RFFM • Jornada ${officialJornada} RFFM`
                      : appJornada !== null && officialJornada && officialJornada !== appJornada
                      ? `Jornada ${appJornada} • RFFM J${officialJornada}`
                      : `Calendario Oficial RFFM • Jornada ${appJornada ?? (officialJornada || 'N/D')}`}
                  </span>
                  <span
                    className={`font-black uppercase tracking-wider ${
                      isLocalTeam ? 'text-emerald-300' : 'text-sky-300'
                    }`}
                  >
                    {isLocalTeam ? 'Partido como Local' : 'Partido como Visitante'}
                  </span>
                </div>
              )}

              {/* Full Match Action Toolbar (Identical for INFANTIL B and RFFM Official Matches) */}
              <div className="border-t border-slate-900/60 pt-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    onClick={() => setShowMatchdayPosterModal(match)}
                    className="text-[10px] font-black text-white bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 flex items-center gap-1.5 px-3 h-8 rounded-xl uppercase shadow-md transition-all cursor-pointer"
                    title="Generar Cartel Oficial de Partido para esta jornada"
                  >
                    <Trophy className="w-3.5 h-3.5 text-amber-300" />
                    <span>Cartel Matchday</span>
                  </Button>

                  <Button
                    onClick={() => handleOpenConvocatoriaModal(match)}
                    className="text-[10px] font-black text-white bg-green-600 hover:bg-green-500 flex items-center gap-1.5 px-3 h-8 rounded-xl uppercase shadow-md transition-all cursor-pointer"
                  >
                    <MessageSquare className="w-3.5 h-3.5 fill-current" />
                    <span>Convocatoria & WhatsApp</span>
                    {(match.convocatoria?.length || 0) > 0 && (
                      <span className="bg-green-800 text-white text-[9px] font-extrabold px-1.5 py-0.2 rounded-full ml-1">
                        {match.convocatoria?.length}
                      </span>
                    )}
                  </Button>

                  <Button
                    onClick={() => handleOpenPlanPartidoModal(match)}
                    className="text-[10px] font-black text-amber-300 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/30 flex items-center gap-1.5 px-3 h-8 rounded-xl uppercase transition-all cursor-pointer shadow-sm"
                  >
                    <Presentation className="w-3.5 h-3.5 text-amber-400" />
                    <span>Plan de Partido (IA Táctica)</span>
                  </Button>

                  <Button
                    onClick={() => handleOpenStatsTrackerModal(match)}
                    className="text-[10px] font-black text-cyan-200 bg-gradient-to-r from-cyan-950/90 to-blue-950/90 hover:from-cyan-900/90 hover:to-blue-900/90 border border-cyan-500/50 flex items-center gap-1.5 px-3 h-8 rounded-xl uppercase transition-all cursor-pointer shadow-md hover:shadow-cyan-500/20"
                  >
                    <Zap className="w-3.5 h-3.5 text-cyan-400 fill-current" />
                    <span>Recoger Estadísticas</span>
                    {(match.estadisticas?.has_live_stats ||
                      (match.goles_favor || 0) > 0 ||
                      (match.goles_contra || 0) > 0 ||
                      Object.values(match.estadisticas?.totales_equipo || {}).some(
                        (v: any) => Number(v) > 0
                      ) ||
                      match.estadisticas?.jugadoras_stats?.some(
                        (s) =>
                          (s.recuperaciones_balon || 0) > 0 ||
                          (s.goles_metidos || 0) > 0 ||
                          (s.goles_encajados || 0) > 0 ||
                          (s.asistencias || 0) > 0 ||
                          (s.tarjetas_amarillas || 0) > 0 ||
                          (s.tarjetas_rojas || 0) > 0 ||
                          (s.perdidas_balon || 0) > 0 ||
                          (s.minutos || 0) > 0
                      )) && (
                      <span className="bg-cyan-500 text-black text-[9px] font-extrabold px-1.5 py-0.2 rounded-full ml-1">
                        ✓
                      </span>
                    )}
                  </Button>

                  {/* Post-Match Feedback Button */}
                  <Button
                    onClick={() => setShowFeedbackModalMatch(withResolvedRffmScore(match))}
                    className={`text-[10px] font-black flex items-center gap-1.5 px-3 h-8 rounded-xl uppercase transition-all cursor-pointer shadow-md ${
                      match.feedback_post_partido
                        ? 'bg-gradient-to-r from-purple-700 via-indigo-700 to-purple-800 hover:from-purple-600 hover:to-indigo-600 text-white border border-purple-400/40 shadow-purple-950/40'
                        : match.estado === 'Finalizado'
                        ? 'bg-purple-950/90 hover:bg-purple-900/90 text-purple-200 border border-purple-500/50 hover:border-purple-400'
                        : 'bg-slate-800 text-slate-300 hover:text-white hover:bg-slate-750 border border-slate-700'
                    }`}
                    title={
                      match.feedback_post_partido
                        ? 'Ver o editar el feedback técnico post-partido'
                        : 'Registrar feedback y debrief técnico post-partido'
                    }
                  >
                    <MessageSquareQuote className="w-3.5 h-3.5 text-purple-300" />
                    <span>Feedback Post-Partido</span>
                    {match.feedback_post_partido ? (
                      <span className="bg-emerald-500 text-slate-950 text-[9px] font-black px-1.5 py-0.2 rounded-md flex items-center gap-0.5">
                        <Star className="w-2.5 h-2.5 fill-current" />
                        {match.feedback_post_partido.puntuacion_general}/5
                      </span>
                    ) : match.estado === 'Finalizado' ? (
                      <span className="bg-purple-500/30 text-purple-200 border border-purple-500/40 text-[9px] font-extrabold px-1.5 py-0.2 rounded-md">
                        Pendiente
                      </span>
                    ) : null}
                  </Button>

                  {match.estado === 'Finalizado' && match.acta && (
                    <Button
                      onClick={() => setShowActaModal(withResolvedRffmScore(match))}
                      variant="ghost"
                      className="text-[10px] font-black text-blue-400 hover:text-white flex items-center gap-1 px-2.5 h-8 bg-blue-500/10 hover:bg-blue-600 rounded-xl uppercase cursor-pointer"
                    >
                      <ClipboardList className="w-3.5 h-3.5" />
                      <span>Ver Acta</span>
                    </Button>
                  )}

                  {federatedActa?.actaUrl && (
                    <a
                      href={federatedActa.actaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[10px] font-black text-amber-300 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 flex items-center gap-1 px-2.5 h-8 rounded-xl uppercase transition-all shadow-sm"
                      title="Abrir Acta Arbitral Oficial de la Federación (RFFM)"
                    >
                      <FileText className="w-3.5 h-3.5 text-amber-400" />
                      <span>Acta RFFM ↗</span>
                    </a>
                  )}

                  {(match.estado === 'Programado' || (match.estado === 'Finalizado' && !match.acta)) && (
                    <Button
                      onClick={() => setShowActaModal(withResolvedRffmScore(match))}
                      className="text-[10px] font-black text-white bg-slate-800 hover:bg-slate-700 flex items-center gap-1 px-2.5 h-8 rounded-xl uppercase cursor-pointer"
                    >
                      <FileCheck className="w-3.5 h-3.5 text-emerald-400" />
                      <span>{match.estado === 'Programado' ? 'Cerrar Partido' : 'Completar Acta'}</span>
                    </Button>
                  )}

                  <Button
                    onClick={() => handleOpenEditModal(match)}
                    variant="ghost"
                    className="text-[10px] font-black text-blue-400 hover:text-white flex items-center gap-1 px-2.5 h-8 bg-blue-500/10 hover:bg-blue-600 rounded-xl uppercase cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    <span>Editar</span>
                  </Button>
                </div>

                <div className="flex items-center gap-1">
                  <Button
                    onClick={() => handleOpenEditModal(match)}
                    variant="ghost"
                    size="icon"
                    title="Editar partido"
                    className="h-8 w-8 text-slate-400 hover:text-blue-400 hover:bg-blue-500/10 rounded-lg cursor-pointer"
                  >
                    <Pencil className="w-4 h-4" />
                  </Button>

                  {canDelete && (
                    <Button
                      onClick={() => setDeletingMatch(match)}
                      variant="ghost"
                      size="icon"
                      title="Eliminar partido"
                      className="h-8 w-8 text-slate-400 hover:text-red-400 hover:bg-red-500/10 rounded-lg cursor-pointer transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  )}
                </div>
              </div>
            </div>
          );
        };

        return (
          <div className="space-y-4">
            <h5 className="font-black text-sm text-white uppercase tracking-wider flex items-center gap-2">
              <span>Calendario de Partidos</span>
            </h5>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {displayedMatches.length > 0 ? (
                displayedMatches.map((match) => renderMatchCard(match))
              ) : (
                <div className="col-span-full py-16 text-center bg-slate-900/10 border border-dashed border-slate-900 rounded-3xl flex flex-col items-center justify-center gap-2">
                  <Trophy className="w-12 h-12 text-slate-800" />
                  <h5 className="font-bold text-white text-sm uppercase">No hay partidos programados</h5>
                  <p className="text-xs text-slate-500 max-w-xs mx-auto">Comienza añadiendo partidos de liga o amistosos al calendario técnico.</p>
                </div>
              )}
            </div>

            {preAppOfficialMatches.length > 0 && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => setShowPreAppOfficialRounds((prev) => !prev)}
                  className="w-full flex items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-slate-900/60 hover:bg-slate-900 border border-slate-800 text-xs font-bold text-slate-300 transition-colors cursor-pointer"
                >
                  <span className="flex items-center gap-2 uppercase tracking-wider">
                    <CalendarDays className="w-4 h-4 text-slate-400" />
                    <span>
                      Jornadas RFFM previas al inicio en la app (RFFM J1–J14 • {preAppOfficialMatches.length} partidos)
                    </span>
                  </span>
                  {showPreAppOfficialRounds ? (
                    <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                  )}
                </button>

                {showPreAppOfficialRounds && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
                    {preAppOfficialMatches.map((match) =>
                      renderMatchCard(match, { isPreAppHistorical: true })
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* Match Result / Acta Editor Modal */}
      {showActaModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm overflow-y-auto">
          <form onSubmit={handleSaveActa} className="bg-slate-900 border border-slate-850 rounded-3xl w-full max-w-4xl my-8 overflow-hidden shadow-2xl animate-in fade-in duration-200">
            <div className="p-6 border-b border-slate-850 flex items-center justify-between bg-slate-900">
              <h3 className="font-bold text-white uppercase tracking-tight flex items-center gap-2">
                <ClipboardList className="w-5 h-5 text-blue-500" />
                <span>Acta y Estadísticas Detalladas: VS {showActaModal.rival}</span>
              </h3>
              <button 
                type="button"
                onClick={() => setShowActaModal(null)}
                className="text-slate-400 hover:text-white text-lg font-bold"
              >
                ✕
              </button>
            </div>

            <div className="p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 max-h-[70vh] overflow-y-auto">
              {/* Left Column: Marcador, Acta y Sustituciones (4 cols on large screens) */}
              <div className="lg:col-span-5 space-y-5">
                <div className="bg-slate-950/40 p-4 rounded-2xl border border-slate-850 space-y-4">
                  <h4 className="text-xs font-extrabold text-white uppercase tracking-wider flex items-center gap-1.5 border-b border-slate-850/60 pb-2">
                    <Trophy className="w-4 h-4 text-amber-500" />
                    <span>Resultado General</span>
                  </h4>
                  
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <div className="flex items-center justify-between">
                        <label className="text-[10px] font-semibold text-slate-400">Goles Club</label>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              const sum = matchPlayerStats.reduce((acc, curr) => acc + (curr.goles_metidos || 0), 0);
                              setShowActaModal({ ...showActaModal, goles_favor: sum });
                              toast.success(`Marcador auto-llenado con la suma de goles: ${sum}`);
                            }}
                            className="text-[9px] text-blue-400 hover:underline font-bold cursor-pointer"
                          >
                            Auto-sumar
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const resetStats = matchPlayerStats.map(s => ({ ...s, goles_metidos: 0, goles_encajados: 0 }));
                              setMatchPlayerStats(resetStats);
                              setShowActaModal({ ...showActaModal, goles_favor: 0, goles_contra: 0 });
                              toast.success('Goles eliminados y marcador puesto a 0 - 0');
                            }}
                            className="text-[9px] text-rose-400 hover:underline font-bold cursor-pointer"
                            title="Poner marcador a 0 - 0 y borrar goles registrados"
                          >
                            Poner a 0-0
                          </button>
                        </div>
                      </div>
                      <input 
                        type="number" 
                        min="0"
                        required
                        value={showActaModal.goles_favor ?? 0}
                        onChange={(e) => setShowActaModal({...showActaModal, goles_favor: parseInt(e.target.value) || 0})}
                        className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1 font-bold"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between">
                        <label className="text-[10px] font-semibold text-slate-400">Goles Rival</label>
                        <button
                          type="button"
                          onClick={() => {
                            setShowActaModal({ ...showActaModal, goles_contra: 0 });
                            toast.success('Goles del rival puestos a 0');
                          }}
                          className="text-[9px] text-rose-400 hover:underline font-bold cursor-pointer"
                        >
                          Poner a 0
                        </button>
                      </div>
                      <input 
                        type="number" 
                        min="0"
                        required
                        value={showActaModal.goles_contra ?? 0}
                        onChange={(e) => setShowActaModal({...showActaModal, goles_contra: parseInt(e.target.value) || 0})}
                        className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1 font-bold"
                      />
                    </div>
                  </div>
                </div>

                {/* Substitutions Section */}
                <div className="bg-slate-950/40 p-4 rounded-2xl border border-slate-850 space-y-4">
                  <h4 className="text-xs font-extrabold text-white uppercase tracking-wider flex items-center gap-1.5 border-b border-slate-850/60 pb-2">
                    <ArrowUpDown className="w-4 h-4 text-emerald-500" />
                    <span>Control de Cambios</span>
                  </h4>

                  {/* Add substitution form */}
                  <div className="space-y-2 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] text-slate-400">Sale {isFemaleTeam ? 'Jugadora' : 'Jugador'}</label>
                        <select
                          value={newSub.saleId}
                          onChange={(e) => setNewSub({...newSub, saleId: e.target.value})}
                          className="w-full bg-slate-950 border border-slate-850 rounded-lg p-1.5 mt-1 text-[11px] text-white focus:outline-none"
                        >
                          <option value="">Selecciona...</option>
                          {players.map(p => (
                            <option key={`sale-${p.id}`} value={p.id}>{(p.apodo && p.apodo.trim()) ? p.apodo.trim() : p.nombre} ({p.dorsal || '•'})</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-400">Entra {isFemaleTeam ? 'Jugadora' : 'Jugador'}</label>
                        <select
                          value={newSub.entraId}
                          onChange={(e) => setNewSub({...newSub, entraId: e.target.value})}
                          className="w-full bg-slate-950 border border-slate-850 rounded-lg p-1.5 mt-1 text-[11px] text-white focus:outline-none"
                        >
                          <option value="">Selecciona...</option>
                          {players.map(p => (
                            <option key={`entra-${p.id}`} value={p.id}>{(p.apodo && p.apodo.trim()) ? p.apodo.trim() : p.nombre} ({p.dorsal || '•'})</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="flex gap-2 items-end">
                      <div className="flex-1">
                        <label className="text-[10px] text-slate-400">Minuto de Cambio</label>
                        <input
                          type="number"
                          min="1"
                          max={matchDuration.totalMinutes + 30}
                          value={newSub.minuto}
                          onChange={(e) => setNewSub({...newSub, minuto: parseInt(e.target.value) || matchDuration.halfMinutes})}
                          className="w-full bg-slate-950 border border-slate-850 rounded-lg p-1.5 mt-1 text-[11px] text-white focus:outline-none"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (!newSub.saleId || !newSub.entraId) {
                            toast.error(isFemaleTeam ? 'Debes seleccionar ambas jugadoras para registrar el cambio.' : 'Debes seleccionar ambos jugadores para registrar el cambio.');
                            return;
                          }
                          if (newSub.saleId === newSub.entraId) {
                            toast.error(isFemaleTeam ? 'Una jugadora no puede cambiarse por sí misma.' : 'Un jugador no puede cambiarse por sí mismo.');
                            return;
                          }
                          setSubstitutions([...substitutions, { ...newSub }]);
                          // Auto set minutes based on category duration: player who left gets 'minuto', player who entered gets 'totalMinutes - minuto'
                          setMatchPlayerStats(stats => stats.map(st => {
                            if (st.playerId === newSub.saleId) {
                              return { ...st, titular: true, minutos: newSub.minuto };
                            }
                            if (st.playerId === newSub.entraId) {
                              return { ...st, titular: false, minutos: Math.max(0, matchDuration.totalMinutes - newSub.minuto) };
                            }
                            return st;
                          }));
                          toast.success('Cambio registrado e incorporado a la distribución de minutos.');
                          setNewSub({ saleId: '', entraId: '', minuto: matchDuration.halfMinutes });
                        }}
                        className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-4 py-2 rounded-lg text-[10px] uppercase h-[30px]"
                      >
                        Añadir
                      </button>
                    </div>
                  </div>

                  {/* Substitutions list */}
                  {substitutions.length > 0 ? (
                    <div className="space-y-1.5 max-h-[140px] overflow-y-auto pt-2 border-t border-slate-850/60">
                      {substitutions.map((sub, i) => {
                        const salePlayer = players.find(p => p.id === sub.saleId);
                        const entraPlayer = players.find(p => p.id === sub.entraId);
                        return (
                          <div key={`sub-item-${i}`} className="flex items-center justify-between bg-slate-950/80 p-2 rounded-xl text-[10px] border border-slate-850">
                            <span className="text-slate-300 font-semibold truncate max-w-[280px]">
                              Min {sub.minuto}': <span className="text-red-400 font-extrabold">↓</span> {salePlayer?.nombre} <span className="text-emerald-400 font-extrabold">↑</span> {entraPlayer?.nombre}
                            </span>
                            <button
                              type="button"
                              onClick={() => setSubstitutions(substitutions.filter((_, idx) => idx !== i))}
                              className="text-red-500 hover:text-red-400 font-bold px-1"
                            >
                              ✕
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-[10px] text-slate-500 italic text-center py-2">No se han registrado sustituciones todavía.</p>
                  )}
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-400">Resumen Técnico del Encuentro</label>
                  <textarea 
                    required
                    value={showActaModal.acta || ''}
                    onChange={(e) => setShowActaModal({...showActaModal, acta: e.target.value})}
                    className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1 h-32"
                    placeholder="Ej. Dominio absoluto de balón, los goles llegaron de jugadas trenzadas por banda izquierda..."
                  />
                </div>
              </div>

              {/* Right Column: Player lineup and detailed stats (7 cols) */}
              <div className="lg:col-span-7 space-y-4">
                <div className="bg-slate-950/40 p-4 rounded-2xl border border-slate-850 flex flex-col h-full space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-850 pb-2">
                    <h4 className="text-xs font-extrabold text-white uppercase tracking-wider flex items-center gap-1.5">
                      <UserCheck className="w-4 h-4 text-blue-400" />
                      <span>Rendimiento Individual de {isFemaleTeam ? 'Jugadoras' : 'Jugadores'}</span>
                    </h4>
                    <span className="text-[10px] font-bold text-slate-400">({players.length} {isFemaleTeam ? 'registradas' : 'registrados'})</span>
                  </div>

                  {players.length === 0 ? (
                    <div className="text-center py-12">
                      <p className="text-xs text-slate-500 italic">No hay {playerNounPlural} en la plantilla activa para este equipo. Agrega {playerNounPlural} en el apartado Plantilla.</p>
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-[500px] overflow-y-auto overflow-x-auto pr-1">
                      <div className="min-w-[620px] space-y-2">
                      {/* Aviso y Contador de Jugadores/as Titulares (Once Inicial) */}
                      {(() => {
                        const titularesCount = matchPlayerStats.filter(s => s.titular).length;
                        if (titularesCount === 11) {
                          return (
                            <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-emerald-950/80 border border-emerald-500/50 text-emerald-300 text-xs font-bold shadow-sm animate-in fade-in">
                              <div className="flex items-center gap-2">
                                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                                <span>¡Aviso: Once inicial completo! Ya tienes 11 {isFemaleTeam ? 'jugadoras puestas' : 'jugadores puestos'} de titulares.</span>
                              </div>
                              <span className="bg-emerald-500 text-slate-950 px-2 py-0.5 rounded font-black text-[10px] font-mono shrink-0">
                                11 / 11 TITULARES
                              </span>
                            </div>
                          );
                        }
                        if (titularesCount > 11) {
                          return (
                            <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-amber-950/80 border border-amber-500/50 text-amber-300 text-xs font-bold shadow-sm animate-in fade-in">
                              <div className="flex items-center gap-2">
                                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                                <span>Aviso: Tienes {titularesCount} titulares {isFemaleTeam ? 'seleccionadas' : 'seleccionados'} (el máximo reglamentario es 11). Desmarca {isFemaleTeam ? 'una' : 'uno'} antes de guardar.</span>
                              </div>
                              <span className="bg-amber-500 text-slate-950 px-2 py-0.5 rounded font-black text-[10px] font-mono shrink-0">
                                {titularesCount} / 11 TITULARES
                              </span>
                            </div>
                          );
                        }
                        return (
                          <div className="flex items-center justify-between px-3 py-1.5 rounded-xl bg-slate-900/60 border border-slate-800 text-xs text-slate-400">
                            <div className="flex items-center gap-1.5">
                              <Users className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                              <span>Alineación titular: <strong className="text-blue-300">{titularesCount} de 11</strong> {isFemaleTeam ? 'puestas' : 'puestos'} de titulares {11 - titularesCount > 0 ? `(faltan ${11 - titularesCount} para completar el once)` : ''}</span>
                            </div>
                            <span className="text-[10px] font-mono font-bold text-slate-400">
                              {titularesCount}/11 TIT
                            </span>
                          </div>
                        );
                      })()}

                      {/* Grid Header */}
                      <div className="grid grid-cols-12 gap-1 px-2 py-1.5 text-[9px] font-black uppercase text-slate-500 tracking-wider">
                        <div className="col-span-3">{isFemaleTeam ? 'Jugadora' : 'Jugador'}</div>
                        <div className="col-span-1 text-center" title="Titular">TIT</div>
                        <div className="col-span-1 text-center" title="Suplente">SUP</div>
                        <div className="col-span-2 text-center" title="Minutos Jugados">MIN</div>
                        <div className="col-span-1 text-center" title="Goles Marcados">GOL</div>
                        <div className="col-span-1 text-center" title="Asistencias">ASI</div>
                        <div className="col-span-1 text-center" title={`Goles Encajados (${isFemaleTeam ? 'Portera' : 'Portero'})`}>ENC</div>
                        <div className="col-span-1 text-center" title="Tarjetas Amarillas">TA</div>
                        <div className="col-span-1 text-center" title="Tarjetas Rojas">TR</div>
                      </div>

                      {/* Players Rows */}
                      {matchPlayerStats.map((stat, idx) => (
                        <div 
                          key={`row-${stat.playerId}`}
                          className={`grid grid-cols-12 gap-1 items-center px-2 py-2 rounded-xl border text-xs transition-colors ${
                            stat.titular 
                              ? 'bg-blue-950/20 border-blue-900/40' 
                              : stat.suplente
                                ? 'bg-emerald-950/15 border-emerald-900/30'
                                : 'bg-slate-950/60 border-slate-850 hover:border-slate-800'
                          }`}
                        >
                          <div className="col-span-3 flex items-center gap-2 truncate">
                            <span className="w-5 h-5 bg-slate-900 border border-slate-800 rounded-full flex items-center justify-center font-black text-[9px] text-slate-300 shrink-0">
                              {stat.dorsal}
                            </span>
                            <div className="truncate">
                              <p className="font-bold text-white text-[11px] truncate leading-tight">{stat.nombre}</p>
                              <p className="text-[9px] text-slate-500 font-semibold uppercase leading-none mt-0.5">{stat.posicion}</p>
                            </div>
                          </div>

                          <div className="col-span-1 flex justify-center">
                            <input 
                              type="checkbox"
                              checked={stat.titular}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                const currentTitulares = matchPlayerStats.filter(s => s.titular).length;
                                if (checked) {
                                  if (currentTitulares >= 11) {
                                    toast.warning('⚠️ Aviso: ¡Ya tienes 11 jugadoras puestas de titulares! (Once inicial completo). Desmarca una titular antes de agregar otra.');
                                    return;
                                  }
                                  if (currentTitulares + 1 === 11) {
                                    toast.success('★ ¡Aviso: Once inicial completo! Ya tienes 11 jugadoras puestas de titulares.');
                                  }
                                }
                                setMatchPlayerStats(prev => prev.map((s, i) => 
                                  i === idx ? { ...s, titular: checked, suplente: checked ? false : s.suplente, minutos: checked ? 90 : (s.suplente ? 30 : 0) } : s
                                ));
                              }}
                              className="w-4 h-4 rounded border-slate-800 bg-slate-950 text-blue-600 focus:ring-blue-500 cursor-pointer"
                            />
                          </div>

                          <div className="col-span-1 flex justify-center">
                            <input 
                              type="checkbox"
                              checked={stat.suplente}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setMatchPlayerStats(prev => prev.map((s, i) => 
                                  i === idx ? { ...s, suplente: checked, titular: checked ? false : s.titular, minutos: checked ? 30 : (s.titular ? 90 : 0) } : s
                                ));
                              }}
                              className="w-4 h-4 rounded border-slate-800 bg-slate-950 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                            />
                          </div>

                          <div className="col-span-2 px-1">
                            <input 
                              type="number"
                              min="0"
                              max="120"
                              value={stat.minutos}
                              onChange={(e) => {
                                const val = parseInt(e.target.value) || 0;
                                setMatchPlayerStats(prev => prev.map((s, i) => 
                                  i === idx ? { ...s, minutos: val } : s
                                ));
                              }}
                              className="w-full bg-slate-950 border border-slate-800 rounded-lg py-1 text-center font-bold text-slate-200 text-xs"
                            />
                          </div>

                          <div className="col-span-1 px-0.5">
                            <input 
                              type="number"
                              min="0"
                              value={stat.goles_metidos}
                              onChange={(e) => {
                                const val = parseInt(e.target.value) || 0;
                                setMatchPlayerStats(prev => {
                                  const updated = prev.map((s, i) => i === idx ? { ...s, goles_metidos: val } : s);
                                  const sum = updated.reduce((acc, curr) => acc + (curr.goles_metidos || 0), 0);
                                  setShowActaModal(cur => cur ? { ...cur, goles_favor: sum } : null);
                                  return updated;
                                });
                              }}
                              className="w-full bg-slate-950 border border-slate-800 rounded-lg py-1 text-center font-bold text-emerald-400 text-xs"
                            />
                          </div>

                          <div className="col-span-1 px-0.5">
                            <input 
                              type="number"
                              min="0"
                              value={stat.asistencias || 0}
                              onChange={(e) => {
                                const val = parseInt(e.target.value) || 0;
                                setMatchPlayerStats(prev => prev.map((s, i) => 
                                  i === idx ? { ...s, asistencias: val } : s
                                ));
                              }}
                              className="w-full bg-slate-950 border border-slate-800 rounded-lg py-1 text-center font-bold text-sky-450 text-xs"
                            />
                          </div>

                          <div className="col-span-1 px-0.5">
                            <input 
                              type="number"
                              min="0"
                              value={stat.goles_encajados}
                              onChange={(e) => {
                                const val = parseInt(e.target.value) || 0;
                                setMatchPlayerStats(prev => {
                                  const updated = prev.map((s, i) => i === idx ? { ...s, goles_encajados: val } : s);
                                  const sumC = updated.reduce((acc, curr) => acc + (curr.goles_encajados || 0), 0);
                                  setShowActaModal(cur => cur ? { ...cur, goles_contra: sumC } : null);
                                  return updated;
                                });
                              }}
                              className="w-full bg-slate-950 border border-slate-800 rounded-lg py-1 text-center font-bold text-indigo-400 text-xs"
                              disabled={stat.posicion !== 'PORTERO'}
                              title={stat.posicion !== 'PORTERO' ? 'Solo para Porteras' : ''}
                            />
                          </div>

                          <div className="col-span-1 px-0.5">
                            <input 
                              type="number"
                              min="0"
                              max="2"
                              value={stat.tarjetas_amarillas}
                              onChange={(e) => {
                                const val = parseInt(e.target.value) || 0;
                                setMatchPlayerStats(prev => prev.map((s, i) => 
                                  i === idx ? { ...s, tarjetas_amarillas: val } : s
                                ));
                              }}
                              className="w-full bg-slate-950 border border-slate-800 rounded-lg py-1 text-center font-bold text-amber-400 text-xs"
                            />
                          </div>

                          <div className="col-span-1 px-0.5">
                            <input 
                              type="number"
                              min="0"
                              max="1"
                              value={stat.tarjetas_rojas}
                              onChange={(e) => {
                                const val = parseInt(e.target.value) || 0;
                                setMatchPlayerStats(prev => prev.map((s, i) => 
                                  i === idx ? { ...s, tarjetas_rojas: val } : s
                                ));
                              }}
                              className="w-full bg-slate-950 border border-slate-800 rounded-lg py-1 text-center font-bold text-red-500 text-xs"
                            />
                          </div>
                        </div>
                      ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="p-6 border-t border-slate-850 flex items-center justify-between gap-2 bg-slate-950 flex-wrap">
              <Button
                type="button"
                onClick={() => {
                  setShowFeedbackModalMatch(showActaModal);
                }}
                className="text-xs bg-purple-600/20 hover:bg-purple-600/30 text-purple-300 border border-purple-500/40 font-bold uppercase flex items-center gap-1.5 cursor-pointer"
              >
                <MessageSquareQuote className="w-3.5 h-3.5 text-purple-400" />
                <span>{showActaModal.feedback_post_partido ? 'Ver / Editar Feedback' : '+ Añadir Feedback Post-Partido'}</span>
              </Button>

              <div className="flex items-center gap-2">
                <Button 
                  type="button" 
                  variant="outline" 
                  onClick={() => setShowActaModal(null)}
                  className="text-xs border-slate-850 text-slate-400 hover:text-white"
                >
                  Cancelar
                </Button>
                <Button 
                  type="submit" 
                  className="text-xs bg-emerald-600 hover:bg-emerald-500 text-white font-bold uppercase"
                >
                  Cerrar Acta e Guardar Estadísticas
                </Button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Official Convocatoria & FIFA EA FC Poster Modal */}
      {showConvocatoriaModal && (() => {
        const selectedPlayersList = players.filter(p => selectedConvocadas.includes(p.id));
        const convMeta = (showConvocatoriaModal.estadisticas as any)?.rffm_meta;
        const convIsRffm = convMeta?.source === 'rffm_calendar';
        const convIsLocal = showConvocatoriaModal.tipo === 'Local';
        const convOurCrest = convIsRffm
          ? String(convIsLocal ? convMeta?.escudoLocal || '' : convMeta?.escudoVisitante || '').trim()
          : '';
        const convRivalCrest = convIsRffm
          ? String(convIsLocal ? convMeta?.escudoVisitante || '' : convMeta?.escudoLocal || '').trim()
          : '';
        const convClubLabel =
          convIsRffm && convMeta?.ourRffmTeamName
            ? String(convMeta.ourRffmTeamName)
            : 'Gestión global de equipo';
        const convDateText =
          !showConvocatoriaModal.fecha ||
          showConvocatoriaModal.fecha.toLowerCase() === 'pendiente'
            ? 'Fecha pendiente'
            : showConvocatoriaModal.fecha.includes('-')
            ? showConvocatoriaModal.fecha.split('-').reverse().join('/')
            : showConvocatoriaModal.fecha;
        const convHoraText =
          showConvocatoriaModal.hora && String(showConvocatoriaModal.hora).trim()
            ? `${showConvocatoriaModal.hora} h`
            : 'Por definir';

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-2 md:p-6 bg-black/90 backdrop-blur-md overflow-y-auto">
            <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-[1400px] my-auto overflow-hidden shadow-2xl animate-in fade-in duration-200 flex flex-col max-h-[95vh]">
              
              {/* Modal Header */}
              <div className="p-4 md:p-5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-950/90 shrink-0">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-amber-500/10 border border-amber-500/20 rounded-2xl flex items-center justify-center text-amber-400 shadow-md">
                    <Trophy className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-black text-white text-sm md:text-base uppercase tracking-tight flex items-center gap-2">
                      <span>Convocatoria Oficial EA FC & Cartel FIFA</span>
                    </h3>
                    <p className="text-xs text-slate-400 font-medium">
                      {selectedTeam} • {convIsLocal ? `${convClubLabel} vs ${showConvocatoriaModal.rival}` : `${showConvocatoriaModal.rival} vs ${convClubLabel}`}
                    </p>
                  </div>
                </div>

                {/* View Switcher Tabs */}
                <div className="flex items-center bg-slate-900 border border-slate-800 p-1 rounded-2xl text-xs gap-1">
                  <button
                    type="button"
                    onClick={() => setActiveConvocatoriaTab('fifa')}
                    className={`px-3 py-1.5 rounded-xl font-black uppercase transition-all flex items-center gap-1.5 ${
                      activeConvocatoriaTab === 'fifa'
                        ? 'bg-amber-500 text-slate-950 shadow-md'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>🎮 Cartel FIFA (PDF)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setShowMatchdayPosterModal(showConvocatoriaModal);
                    }}
                    className="px-3 py-1.5 rounded-xl font-black uppercase text-amber-300 hover:text-white bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 transition-all flex items-center gap-1.5 cursor-pointer"
                    title="Abrir Cartel FIFA MATCHDAY (Anuncio de Partido)"
                  >
                    <Flame className="w-3.5 h-3.5 fill-current text-amber-400" />
                    <span>Anuncio MATCHDAY</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveConvocatoriaTab('hoja')}
                    className={`px-3 py-1.5 rounded-xl font-black uppercase transition-all flex items-center gap-1.5 ${
                      activeConvocatoriaTab === 'hoja'
                        ? 'bg-blue-600 text-white shadow-md'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>📄 Hoja Oficial A4 ({selectedPlayersList.length})</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveConvocatoriaTab('editor')}
                    className={`px-3 py-1.5 rounded-xl font-black uppercase transition-all flex items-center gap-1.5 ${
                      activeConvocatoriaTab === 'editor'
                        ? 'bg-green-600 text-white shadow-md'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>⚙️ Selección y Citación</span>
                  </button>
                </div>

                <button 
                  type="button"
                  onClick={() => setShowConvocatoriaModal(null)}
                  className="text-slate-400 hover:text-white text-lg font-bold w-8 h-8 rounded-full bg-slate-800 flex items-center justify-center hover:bg-slate-700 transition-colors"
                >
                  ✕
                </button>
              </div>

              {/* Modal Body */}
              <div className="p-4 md:p-6 overflow-y-auto flex-1">
                {activeConvocatoriaTab === 'fifa' ? (
                  /* TAB 1: CARTEL ESTILO FIFA EA FC ULTIMATE TEAM (CON PDF & PNG EXPORT) */
                  <div className="space-y-6">
                    {/* Top Action Bar */}
                    <div className="bg-slate-950/80 border border-amber-500/30 p-4 rounded-2xl flex flex-wrap items-center justify-between gap-3 shadow-lg">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="w-3 h-3 rounded-full bg-amber-400 animate-pulse" />
                        <span className="font-extrabold text-amber-300 uppercase tracking-wide">
                          Cartel Vistoso Estilo FIFA EA FC Convocatoria ({selectedPlayersList.length} {isFemaleTeam ? 'Convocadas' : 'Convocados'})
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          onClick={handleExportFifaPdf}
                          className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs uppercase px-4 py-2 rounded-xl flex items-center gap-2 shadow-lg shadow-amber-950/50"
                        >
                          <FileDown className="w-4 h-4" />
                          <span>Descargar Cartel PDF (FIFA)</span>
                        </Button>

                        <Button
                          type="button"
                          onClick={handleExportFifaPng}
                          className="bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs uppercase px-4 py-2 rounded-xl flex items-center gap-2 shadow-lg shadow-emerald-950/50"
                        >
                          <ImageIcon className="w-4 h-4" />
                          <span>Descargar Imagen PNG (WhatsApp)</span>
                        </Button>

                        <Button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(whatsappMsgText);
                            toast.success('¡Texto de la convocatoria copiado al portapapeles!');
                          }}
                          variant="outline"
                          className="border-slate-800 text-slate-300 hover:text-white font-bold text-xs uppercase px-3 py-2 rounded-xl flex items-center gap-1.5"
                        >
                          <Copy className="w-3.5 h-3.5 text-sky-400" />
                          <span>Copiar Texto</span>
                        </Button>

                        <Button
                          type="button"
                          onClick={() => setActiveConvocatoriaTab('editor')}
                          variant="outline"
                          className="border-amber-500/40 text-amber-400 hover:bg-amber-500/10 font-extrabold text-xs uppercase px-3 py-2 rounded-xl flex items-center gap-1.5"
                        >
                          <span>✏️ Cambiar Convocadas</span>
                        </Button>
                      </div>
                    </div>

                    {/* FIFA EA FC Ultimate Team Poster Canvas Element (Vertical Story Format for Mobile - Corporate Blue & Silver Theme) */}
                    <div className="flex justify-center">
                      <div 
                        id="fifa-poster-export" 
                        className="bg-gradient-to-br from-blue-950 via-[#0b182e] to-slate-950 text-white p-5 sm:p-7 rounded-3xl border-2 border-slate-300/60 relative shadow-[0_0_30px_rgba(30,58,138,0.5)] overflow-hidden w-full max-w-[500px] space-y-4"
                        style={{ fontFamily: 'system-ui, -apple-system, sans-serif' }}
                      >
                        {/* Glow and Background FX */}
                        <div className="absolute top-0 right-0 w-80 h-80 bg-blue-500/20 rounded-full blur-3xl pointer-events-none" />
                        <div className="absolute bottom-0 left-0 w-80 h-80 bg-slate-300/15 rounded-full blur-3xl pointer-events-none" />

                        {/* Top Header Banner - Vertical Stack */}
                        <div className="relative z-10 text-center border-b-2 border-slate-300/40 pb-4">
                          <div className="w-16 h-16 rounded-2xl bg-white border-2 border-blue-600 p-1.5 shadow-2xl flex items-center justify-center mx-auto mb-2.5 shrink-0">
                            <ClubMatchCrest crestUrl={convOurCrest} alt={convClubLabel} />
                          </div>

                          <h2 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-100 uppercase italic leading-none mb-1 drop-shadow-sm">
                            {convClubLabel}
                          </h2>
                          
                          <p className="text-xs font-black text-slate-300 uppercase tracking-wide mb-2">
                            {selectedTeam} • {showConvocatoriaModal.competicion}
                          </p>

                          <div className="flex flex-wrap items-center justify-center gap-2 text-xs">
                            <span className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 font-extrabold text-slate-100 bg-blue-900/80 px-3 py-1 rounded-lg border border-slate-300/30 shadow-sm">
                              <span>📅</span>
                              <span>{convDateText}</span>
                            </span>
                            <span className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 text-[10px] font-black px-2.5 py-1 rounded-lg uppercase shadow-sm border border-slate-200/40 ${
                              convIsLocal ? 'bg-blue-600 text-white' : 'bg-slate-700 text-slate-100'
                            }`}>
                              {convIsLocal ? '🏠 PARTIDO EN CASA' : '🚌 PARTIDO FUERA'}
                            </span>
                          </div>
                        </div>

                        {/* Matchup Banner */}
                        <div className="relative z-10 bg-gradient-to-b from-blue-900/50 via-slate-900/90 to-blue-950/60 border border-slate-300/40 rounded-2xl p-3.5 shadow-xl space-y-3">
                          <div className="flex items-center justify-between text-center gap-2">
                            <div className="flex-1 flex flex-col items-center">
                              <div className="w-10 h-10 mb-1 flex items-center justify-center">
                                {convIsLocal ? (
                                  <div className="w-10 h-10 bg-white p-1 rounded-xl shadow-md border border-slate-700">
                                    <ClubMatchCrest crestUrl={convOurCrest} alt={convClubLabel} />
                                  </div>
                                ) : (
                                  <RivalBadge 
                                    rivalName={showConvocatoriaModal.rival} 
                                    fallbackCrestUrl={convRivalCrest}
                                    size="md" 
                                    onUploadClick={() => {
                                      setCrestModalTargetRival(showConvocatoriaModal.rival);
                                      setShowRivalCrestsModal(true);
                                    }}
                                  />
                                )}
                              </div>
                              <p className="text-[9px] font-black text-slate-300 uppercase tracking-widest">LOCAL</p>
                              <p className="text-sm font-black text-white uppercase tracking-tight leading-tight mt-0.5">
                                {convIsLocal ? convClubLabel : showConvocatoriaModal.rival}
                              </p>
                            </div>
                            
                            <div className="w-10 h-10 bg-slate-200/20 border-2 border-slate-200/80 rounded-full flex items-center justify-center text-slate-100 font-black text-xs italic shadow-inner shrink-0">
                              VS
                            </div>

                            <div className="flex-1 flex flex-col items-center">
                              <div className="w-10 h-10 mb-1 flex items-center justify-center">
                                {convIsLocal ? (
                                  <RivalBadge 
                                    rivalName={showConvocatoriaModal.rival} 
                                    fallbackCrestUrl={convRivalCrest}
                                    size="md" 
                                    onUploadClick={() => {
                                      setCrestModalTargetRival(showConvocatoriaModal.rival);
                                      setShowRivalCrestsModal(true);
                                    }}
                                  />
                                ) : (
                                  <div className="w-10 h-10 bg-white p-1 rounded-xl shadow-md border border-slate-700">
                                    <ClubMatchCrest crestUrl={convOurCrest} alt={convClubLabel} />
                                  </div>
                                )}
                              </div>
                              <p className="text-[9px] font-black text-slate-300 uppercase tracking-widest">VISITANTE</p>
                              <p className="text-sm font-black text-white uppercase tracking-tight leading-tight mt-0.5">
                                {convIsLocal ? showConvocatoriaModal.rival : convClubLabel}
                              </p>
                            </div>
                          </div>

                          {/* Logistics Section */}
                          <div className="grid grid-cols-2 gap-2 pt-2.5 border-t border-slate-300/20 text-xs">
                            <div className="bg-slate-950/80 p-2.5 rounded-xl border border-slate-300/30">
                              <span className="text-[9px] text-slate-300 font-extrabold uppercase block mb-0.5">⏰ HORA PARTIDO</span>
                              <span className="font-black text-blue-200 text-xs">
                                {convHoraText}
                              </span>
                            </div>

                            <div className="bg-slate-950/80 p-2.5 rounded-xl border border-slate-300/30">
                              <span className="text-[9px] text-slate-300 font-extrabold uppercase block mb-0.5">⏱️ HORA CITACIÓN</span>
                              <span className="font-black text-slate-100 text-xs">{citacionHora || '1h 15m antes'}</span>
                            </div>

                            <div className="col-span-2 bg-slate-950/80 p-2.5 rounded-xl border border-blue-400/40">
                              <span className="text-[9px] text-blue-300 font-extrabold uppercase block mb-0.5">📍 LUGAR / CAMPO DE JUEGO</span>
                              <span className="font-bold text-white text-xs leading-snug block whitespace-normal break-words">{citacionLugar}</span>
                            </div>

                            <div className="col-span-2 bg-slate-950/80 p-2.5 rounded-xl border border-slate-300/40">
                              <span className="text-[9px] text-slate-300 font-extrabold uppercase block mb-0.5">👕 INDUMENTARIA Y EQUIPACIÓN</span>
                              <span className="font-bold text-white text-xs leading-snug block whitespace-normal break-words">{citacionEquipacion}</span>
                            </div>
                          </div>
                        </div>

                        {/* Roster Section: FUT Player Cards Grid */}
                        <div className="relative z-10 space-y-2">
                          <div className="flex items-center justify-between border-b border-slate-300/30 pb-1.5">
                            <div className="flex items-center gap-1.5">
                              <Trophy className="w-4 h-4 text-slate-200" />
                              <h3 className="text-xs font-black text-slate-200 uppercase tracking-wider">
                                {playerNounPluralUpper} {convocadosNounUpper} ({selectedPlayersList.length})
                              </h3>
                            </div>
                          </div>

                          {selectedPlayersList.length === 0 ? (
                            <div className="p-6 text-center text-slate-400 italic text-xs bg-slate-950/40 rounded-2xl border border-slate-800">
                              No se han seleccionado {playerNounPlural} {convocadosNoun} aún.
                            </div>
                          ) : (
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                              {selectedPlayersList.map((player) => {
                                const pos = player.posicion || (isFemaleTeam ? 'Jugadora' : 'Jugador');
                                const isPor = pos.toLowerCase().includes('port') || pos.toLowerCase().includes('gk');
                                const isDef = pos.toLowerCase().includes('def') || pos.toLowerCase().includes('lat') || pos.toLowerCase().includes('centr');
                                const isMed = pos.toLowerCase().includes('med') || pos.toLowerCase().includes('pivote') || pos.toLowerCase().includes('mc');
                                
                                let posTag = 'DEL';
                                let posBg = 'bg-blue-600/30 text-blue-200 border-blue-400/50';
                                if (isPor) { posTag = 'POR'; posBg = 'bg-slate-200 text-blue-950 border-white font-black'; }
                                else if (isDef) { posTag = 'DEF'; posBg = 'bg-slate-700/60 text-slate-200 border-slate-400/50'; }
                                else if (isMed) { posTag = 'MED'; posBg = 'bg-sky-600/30 text-sky-200 border-sky-400/50'; }

                                return (
                                  <div 
                                    key={`fifa-card-${player.id}`}
                                    className="bg-gradient-to-b from-blue-950/70 via-slate-900 to-slate-950 border-2 border-slate-300/50 rounded-2xl p-2 sm:p-2.5 flex flex-col justify-between shadow-lg relative overflow-hidden transition-all group"
                                  >
                                    {/* Top Row: Dorsal + Position Badge */}
                                    <div className="flex items-start justify-between relative z-10">
                                      <span className="text-base sm:text-lg font-black text-slate-100 font-mono leading-none drop-shadow">
                                        #{player.dorsal || '•'}
                                      </span>
                                      <span className={`text-[8px] font-black px-1.5 py-0.5 rounded border uppercase tracking-wider ${posBg}`}>
                                        {posTag}
                                      </span>
                                    </div>

                                    {/* Center: Player Photo / Avatar from Plantilla */}
                                    <div className="my-1.5 flex justify-center items-center relative z-10">
                                      {player.foto_url ? (
                                        <div className="relative w-16 h-16 sm:w-20 sm:h-20 rounded-2xl overflow-hidden border-2 border-slate-300/50 shadow-xl bg-slate-950 flex items-center justify-center shrink-0">
                                          <img 
                                            src={player.foto_url} 
                                            alt={(player.apodo && player.apodo.trim()) ? player.apodo.trim() : player.nombre}
                                            className="w-full h-full object-cover object-top"
                                            crossOrigin="anonymous"
                                            referrerPolicy="no-referrer"
                                            onError={(e) => {
                                              (e.currentTarget as HTMLElement).style.display = 'none';
                                              const parent = (e.currentTarget as HTMLElement).parentElement;
                                              if (parent) {
                                                parent.classList.add('bg-gradient-to-b', 'from-blue-900/60', 'to-slate-950');
                                                const fallbackSpan = document.createElement('span');
                                                fallbackSpan.className = 'text-xs font-black text-slate-300 font-mono';
                                                fallbackSpan.innerText = '#' + (player.dorsal || '•');
                                                parent.appendChild(fallbackSpan);
                                              }
                                            }}
                                          />
                                          <div className="absolute inset-x-0 bottom-0 h-4 bg-gradient-to-t from-slate-950/70 to-transparent pointer-events-none" />
                                        </div>
                                      ) : (
                                        <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl border-2 border-slate-400/30 bg-gradient-to-b from-blue-900/40 via-slate-900 to-slate-950 flex flex-col items-center justify-center shadow-inner text-slate-300 shrink-0">
                                          <Shirt className="w-7 h-7 sm:w-8 sm:h-8 text-blue-300/80 mb-0.5" />
                                          <span className="text-[9px] font-black text-slate-400 font-mono">#{player.dorsal || '•'}</span>
                                        </div>
                                      )}
                                    </div>

                                    {/* Player Nickname Only (Solo apodo, sin apellidos) */}
                                    <div className="my-1.5 text-center relative z-10 px-1 min-h-[30px] flex items-center justify-center">
                                      <p className="font-black text-xs sm:text-[13px] text-white uppercase tracking-tight truncate leading-tight drop-shadow-sm">
                                        {(player.apodo && player.apodo.trim()) ? player.apodo.trim() : player.nombre}
                                      </p>
                                    </div>

                                    {/* Bottom Footer Bar */}
                                    <div className="flex items-center justify-between border-t border-slate-300/20 pt-1 mt-1 relative z-10">
                                      <span className="text-[8px] font-extrabold text-cyan-200 uppercase tracking-widest truncate">
                                        GESTIÓN GLOBAL DE EQUIPO
                                      </span>
                                      <span className="text-[9px]">⚽</span>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>

                        {/* Observations / Notes */}
                        {citacionNotas && (
                          <div className="relative z-10 bg-slate-950/80 border border-slate-300/30 rounded-xl p-2.5 text-xs">
                            <span className="text-[9px] font-black text-slate-200 uppercase block mb-1">📌 INDICACIONES DEL CUERPO TÉCNICO:</span>
                            <p className="text-slate-300 text-[10px] whitespace-pre-line leading-relaxed font-medium">
                              {citacionNotas}
                            </p>
                          </div>
                        )}

                        {/* Poster Footer */}
                        <div className="relative z-10 border-t-2 border-slate-300/40 pt-3 text-center text-[10px] font-black text-slate-300 uppercase tracking-widest">
                          <p className="text-cyan-300 flex items-center justify-center gap-1.5 flex-wrap px-2">
                            <span>💙🤍</span>
                            <span className="italic">{citacionMensajeMotivacional || '¡VAMOS GESTIÓN GLOBAL DE EQUIPO! ¡A POR LA VICTORIA!'}</span>
                            <span>⚽🔥</span>
                          </p>
                        </div>

                      </div>
                    </div>
                  </div>
                ) : activeConvocatoriaTab === 'hoja' ? (
                  /* TAB 2: HOJA OFICIAL DE CONVOCATORIA A4 IMPRIMIBLE Y PDF */
                  <div className="space-y-6">
                    {/* Top Action Bar */}
                    <div className="bg-slate-950/80 border border-blue-500/30 p-4 rounded-2xl flex flex-wrap items-center justify-between gap-3 shadow-lg">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="w-3 h-3 rounded-full bg-blue-400 animate-pulse" />
                        <span className="font-extrabold text-blue-300 uppercase tracking-wide">
                          Hoja Oficial de Convocatoria A4 Imprimible ({selectedPlayersList.length} Convocadas)
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          onClick={handleExportHojaA4Pdf}
                          className="bg-blue-600 hover:bg-blue-500 text-white font-black text-xs uppercase px-4 py-2 rounded-xl flex items-center gap-2 shadow-lg shadow-blue-950/50"
                        >
                          <FileDown className="w-4 h-4" />
                          <span>Descargar PDF A4</span>
                        </Button>

                        <Button
                          type="button"
                          onClick={() => setActiveConvocatoriaTab('editor')}
                          className="bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs uppercase px-3 py-2 rounded-xl flex items-center gap-1.5"
                        >
                          <Users className="w-3.5 h-3.5" />
                          <span>Modificar Lista</span>
                        </Button>
                      </div>
                    </div>

                    {/* A4 Sheet Container */}
                    <div className="flex justify-center overflow-x-auto pb-6">
                      <div
                        id="hoja-oficial-export"
                        className="w-[794px] min-h-[1123px] bg-white text-slate-900 p-8 shadow-2xl flex flex-col justify-between font-sans relative border border-slate-200"
                        style={{ boxSizing: 'border-box' }}
                      >
                        {/* Header */}
                        <div>
                          <div className="flex items-center justify-between border-b-2 border-blue-900 pb-4 mb-4">
                            <div className="flex items-center gap-3">
                              <div className="w-12 h-12 shrink-0 flex items-center justify-center">
                                <ClubMatchCrest crestUrl={convOurCrest} alt={convClubLabel} />
                              </div>
                              <div>
                                <h1 className="text-xl font-black tracking-tight text-blue-950 uppercase leading-none">
                                  {convClubLabel}
                                </h1>
                                <p className="text-xs font-bold text-slate-600 uppercase tracking-widest mt-1">
                                  HOJA OFICIAL DE CONVOCATORIA DE PARTIDO
                                </p>
                                <p className="text-[11px] font-extrabold text-blue-700 uppercase">
                                  {selectedTeam}
                                </p>
                              </div>
                            </div>

                            <div className="text-right text-xs">
                              <span className="inline-block bg-blue-950 text-white font-black text-[10px] uppercase px-2.5 py-1 rounded">
                                COMPETICIÓN OFICIAL
                              </span>
                              <p className="text-[11px] font-bold text-slate-500 mt-1">
                                {convIsRffm ? `Temporada ${currentConfig.temporada || '2026-2027'}` : 'Temporada 2024 / 2025'}
                              </p>
                            </div>
                          </div>

                          {/* Match Info Strip */}
                          <div className="grid grid-cols-3 gap-3 bg-slate-100 p-3 rounded-xl border border-slate-300 mb-5 text-xs">
                            <div>
                              <span className="text-[9px] font-black text-slate-500 uppercase block">ENCUENTRO:</span>
                              <p className="font-extrabold text-blue-950 text-sm truncate">
                                {convIsLocal ? `${convClubLabel} vs ${showConvocatoriaModal.rival}` : `${showConvocatoriaModal.rival} vs ${convClubLabel}`}
                              </p>
                              <p className="text-[10px] text-slate-600 font-semibold mt-0.5">
                                Condición: <strong className="text-blue-900 font-bold">{showConvocatoriaModal.tipo || 'Oficial'}</strong>
                              </p>
                            </div>

                            <div>
                              <span className="text-[9px] font-black text-slate-500 uppercase block">FECHA & HORARIOS:</span>
                              <p className="font-bold text-slate-800">
                                📅 {convDateText} • {convHoraText}
                              </p>
                              <p className="text-[11px] font-extrabold text-amber-700 mt-0.5">
                                ⏰ Citación: {citacionHora || 'Consultar'}
                              </p>
                            </div>

                            <div>
                              <span className="text-[9px] font-black text-slate-500 uppercase block">UBICACIÓN & EQUIPACIÓN:</span>
                              <p className="font-semibold text-slate-800 text-[11px] truncate">
                                📍 {citacionLugar || 'Campo Municipal'}
                              </p>
                              <p className="text-[10px] text-slate-600 truncate mt-0.5">
                                👕 {citacionEquipacion || '1ª Equipación Oficial'}
                              </p>
                            </div>
                          </div>

                          {/* Player Grid with Photos */}
                          <div className="mb-4">
                            <div className="flex items-center justify-between border-b border-slate-300 pb-1 mb-3">
                              <span className="text-xs font-black text-blue-950 uppercase tracking-wide">
                                RELACIÓN DE {playerNounPluralUpper} {convocadosNounUpper} ({selectedPlayersList.length})
                              </span>
                              <span className="text-[10px] font-bold text-slate-500">
                                Con fotografía oficial de plantilla
                              </span>
                            </div>

                            <div className="grid grid-cols-2 gap-2.5">
                              {selectedPlayersList.map((player) => {
                                const pos = player.posicion || (isFemaleTeam ? 'Jugadora' : 'Jugador');
                                const isPor = pos.toLowerCase().includes('port') || pos.toLowerCase().includes('gk');
                                const isDef = pos.toLowerCase().includes('def') || pos.toLowerCase().includes('lat') || pos.toLowerCase().includes('centr');
                                const isMed = pos.toLowerCase().includes('med') || pos.toLowerCase().includes('pivote') || pos.toLowerCase().includes('mc');
                                
                                let posTag = 'DEL';
                                let posBg = 'bg-blue-100 text-blue-900 border-blue-300';
                                if (isPor) { posTag = 'POR'; posBg = 'bg-amber-100 text-amber-900 border-amber-300'; }
                                else if (isDef) { posTag = 'DEF'; posBg = 'bg-slate-200 text-slate-800 border-slate-300'; }
                                else if (isMed) { posTag = 'MED'; posBg = 'bg-cyan-100 text-cyan-900 border-cyan-300'; }

                                return (
                                  <div
                                    key={`hoja-row-${player.id}`}
                                    className="flex items-center gap-3 p-2 rounded-xl border border-slate-200 bg-slate-50/80 shadow-xs"
                                  >
                                    {/* Player Photo */}
                                    <div className="w-12 h-14 rounded-lg overflow-hidden border border-slate-300 bg-slate-200 shrink-0 flex items-center justify-center relative">
                                      {player.foto_url ? (
                                        <img
                                          src={player.foto_url}
                                          alt={player.nombre}
                                          className="w-full h-full object-cover object-top"
                                          crossOrigin="anonymous"
                                          referrerPolicy="no-referrer"
                                        />
                                      ) : (
                                        <User className="w-6 h-6 text-slate-400" />
                                      )}
                                    </div>

                                    {/* Info */}
                                    <div className="flex-1 min-w-0">
                                      <div className="flex items-center justify-between gap-1">
                                        <span className="font-mono font-black text-blue-950 text-base leading-none">
                                          #{player.dorsal || '•'}
                                        </span>
                                        <span className={`text-[8px] font-black px-1.5 py-0.5 rounded border uppercase ${posBg}`}>
                                          {posTag}
                                        </span>
                                      </div>
                                      <p className="font-black text-xs text-slate-900 uppercase truncate mt-0.5">
                                        {(player.apodo && player.apodo.trim()) ? player.apodo.trim() : player.nombre}
                                      </p>
                                      <p className="text-[9px] text-slate-500 font-medium truncate">
                                        {player.posicion || (isFemaleTeam ? 'Jugadora' : 'Jugador')}
                                      </p>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </div>

                        {/* Footer with Notes & Signatures */}
                        <div className="mt-4 pt-3 border-t-2 border-slate-300 space-y-4">
                          {citacionNotas && (
                            <div className="bg-slate-100 p-2.5 rounded-lg border border-slate-300 text-xs">
                              <span className="text-[9px] font-black text-slate-700 uppercase block mb-0.5">
                                📌 INDICACIONES Y PAUTAS TÉCNICAS:
                              </span>
                              <p className="text-slate-700 text-[10px] leading-relaxed whitespace-pre-line font-medium">
                                {citacionNotas}
                              </p>
                            </div>
                          )}

                          {/* Signatures */}
                          <div className="grid grid-cols-3 gap-4 text-center pt-2">
                            <div className="border-t border-slate-400 pt-1">
                              <p className="text-[9px] font-black uppercase text-slate-600">Primer Entrenador</p>
                              <p className="text-[8px] text-slate-400 italic mt-3">Firma / Conforme</p>
                            </div>
                            <div className="border-t border-slate-400 pt-1">
                              <p className="text-[9px] font-black uppercase text-slate-600">Delegado de Equipo</p>
                              <p className="text-[8px] text-slate-400 italic mt-3">Firma / Conforme</p>
                            </div>
                            <div className="border-t border-slate-400 pt-1">
                              <p className="text-[9px] font-black uppercase text-slate-600">Árbitro / Mesa</p>
                              <p className="text-[8px] text-slate-400 italic mt-3">Firma / Revisión</p>
                            </div>
                          </div>

                          <div className="flex items-center justify-between text-[8px] text-slate-500 font-semibold uppercase tracking-wider pt-2 border-t border-slate-200">
                            <span>GESTIÓN GLOBAL DE EQUIPO • FÚTBOL BASE Y SENIOR</span>
                            <span>DOCUMENTO OFICIAL GESTIÓN GLOBAL DE EQUIPO</span>
                            <span>{new Date().toLocaleDateString('es-ES')}</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  /* TAB 2: EDITOR DE DATOS Y CONVOCADAS + WHATSAPP CORPORATIVO */
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                    {/* Col 1: Jugadores/as de la Plantilla (5 Cols) */}
                    <div className="lg:col-span-5 bg-slate-950/50 border border-slate-850 p-4 rounded-2xl flex flex-col space-y-3">
                <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-green-400" />
                    <span className="text-xs font-extrabold text-white uppercase tracking-wider">Selección de {convocadosNounUpper}</span>
                  </div>
                  <span className="bg-green-500/10 text-green-400 border border-green-500/20 text-[10px] font-black px-2 py-0.5 rounded-full">
                    {selectedPlayersList.length} / {players.length} {convocadosNoun}
                  </span>
                </div>

                {/* Filters */}
                <div className="space-y-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      placeholder="Buscar por nombre, apodo o dorsal..."
                      value={searchPlayerQuery}
                      onChange={(e) => setSearchPlayerQuery(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-800 text-xs text-white pl-8 pr-3 py-1.5 rounded-xl focus:outline-none focus:border-green-500"
                    />
                  </div>

                  {/* Position filters */}
                  <div className="flex items-center justify-between gap-1 text-[10px]">
                    <div className="flex items-center gap-1 overflow-x-auto py-1 max-w-[280px]">
                      {['TODAS', isFemaleTeam ? 'Portera' : 'Portero', 'Defensa', 'Centrocampista', isFemaleTeam ? 'Delantera' : 'Delantero'].map(pos => (
                        <button
                          key={pos}
                          type="button"
                          onClick={() => setFilterPosition(pos)}
                          className={`px-2 py-0.5 rounded-md font-bold uppercase transition-all whitespace-nowrap ${
                            filterPosition === pos 
                              ? 'bg-green-600 text-white' 
                              : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
                          }`}
                        >
                          {pos === 'TODAS' ? (isFemaleTeam ? 'Todas' : 'Todos') : pos.substring(0, 3)}
                        </button>
                      ))}
                    </div>

                    <div className="flex gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedConvocadas(players.map(p => p.id));
                          setIsMsgCustomEdited(false);
                          toast.success(isFemaleTeam ? 'Todas las jugadoras seleccionadas.' : 'Todos los jugadores seleccionados.');
                        }}
                        className="text-[9px] text-green-400 hover:underline font-bold"
                      >
                        {isFemaleTeam ? 'Todas' : 'Todos'}
                      </button>
                      <span className="text-slate-600">|</span>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedConvocadas([]);
                          setIsMsgCustomEdited(false);
                          toast.info('Selección vaciada.');
                        }}
                        className="text-[9px] text-slate-400 hover:underline font-bold"
                      >
                        {isFemaleTeam ? 'Ninguna' : 'Ninguno'}
                      </button>
                    </div>
                  </div>

                  {/* Discipline / Availability Quick Filter */}
                  <div className="flex items-center gap-1 text-[10px] pt-0.5 overflow-x-auto">
                    <button
                      type="button"
                      onClick={() => setFilterDiscipline('TODOS')}
                      className={`px-2 py-0.5 rounded-md font-extrabold uppercase transition-all whitespace-nowrap text-[9px] ${
                        filterDiscipline === 'TODOS'
                          ? 'bg-slate-700 text-white border border-slate-600'
                          : 'bg-slate-900/60 text-slate-400 hover:text-slate-200 border border-slate-800'
                      }`}
                    >
                      Todos ({players.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setFilterDiscipline('DISPONIBLES')}
                      className={`px-2 py-0.5 rounded-md font-extrabold uppercase transition-all whitespace-nowrap text-[9px] flex items-center gap-1 ${
                        filterDiscipline === 'DISPONIBLES'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-900/60 text-emerald-400 hover:text-emerald-300 border border-emerald-900/40'
                      }`}
                    >
                      <span>🟢 Disponibles</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setFilterDiscipline('SANCIONADOS')}
                      className={`px-2 py-0.5 rounded-md font-extrabold uppercase transition-all whitespace-nowrap text-[9px] flex items-center gap-1 ${
                        filterDiscipline === 'SANCIONADOS'
                          ? 'bg-red-600 text-white'
                          : 'bg-slate-900/60 text-red-400 hover:text-red-300 border border-red-900/40'
                      }`}
                    >
                      <span>🚫 Sancionados / ⚠️ Apercibidos</span>
                    </button>
                  </div>
                </div>

                {/* Player Checklist with Comprehensive Statistics */}
                <div className="space-y-2 max-h-[440px] overflow-y-auto pr-1">
                  {players.length === 0 ? (
                    <div className="p-8 text-center text-slate-500 italic text-xs">
                      No hay {playerNounPlural} {isFemaleTeam ? 'registradas' : 'registrados'} en la plantilla de este equipo.
                    </div>
                  ) : (
                    players
                      .filter(p => {
                        const matchesSearch = `${p.apodo || ''} ${p.nombre} ${p.apellidos} ${p.dorsal}`
                          .toLowerCase()
                          .includes(searchPlayerQuery.toLowerCase());
                        const matchesPos = filterPosition === 'TODAS' || 
                          (p.posicion || '').toLowerCase().includes(filterPosition.toLowerCase());
                        
                        const pStats = playerLeagueStatsMap[p.id];
                        let matchesDisc = true;
                        if (filterDiscipline === 'DISPONIBLES') {
                          matchesDisc = !pStats?.estaSancionado;
                        } else if (filterDiscipline === 'SANCIONADOS') {
                          matchesDisc = !!(pStats?.estaSancionado || pStats?.esApercibido);
                        }

                        return matchesSearch && matchesPos && matchesDisc;
                      })
                      .map(p => {
                        const isSelected = selectedConvocadas.includes(p.id);
                        const stats = playerLeagueStatsMap[p.id] || {
                          amarillas: 0,
                          rojas: 0,
                          minutosLiga: 0,
                          convocatorias: 0,
                          titularidades: 0,
                          suplencias: 0,
                          estaSancionado: false,
                          partidosSancion: 0,
                          motivoSancion: '',
                          esApercibido: false
                        };

                        return (
                          <div
                            key={`conv-check-${p.id}`}
                            onClick={() => {
                              if (!isSelected && stats.estaSancionado) {
                                toast.warning(`⚠️ ATENCIÓN: ${p.nombre} está sancionado (${stats.partidosSancion} part. por ${stats.motivoSancion}). Revisa la convocatoria para evitar alineación indebida.`, {
                                  duration: 5000
                                });
                              }
                              setSelectedConvocadas(prev => 
                                isSelected ? prev.filter(id => id !== p.id) : [...prev, p.id]
                              );
                              setIsMsgCustomEdited(false);
                            }}
                            className={`p-2.5 rounded-2xl border transition-all cursor-pointer ${
                              isSelected
                                ? 'bg-green-950/25 border-green-500/50 text-white shadow-sm'
                                : stats.estaSancionado
                                  ? 'bg-red-950/15 border-red-900/40 hover:border-red-700/60 text-slate-300'
                                  : 'bg-slate-900/50 border-slate-850 hover:border-slate-700 text-slate-300'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2.5">
                              {/* Left: Avatar + Player Info & Badges */}
                              <div className="flex items-start gap-2.5 flex-1 min-w-0">
                                {/* Photo / Dorsal */}
                                <div className="relative w-9 h-9 rounded-xl overflow-hidden border border-slate-700 bg-slate-800 shrink-0 flex items-center justify-center mt-0.5">
                                  {p.foto_url ? (
                                    <img 
                                      src={p.foto_url} 
                                      alt={(p.apodo && p.apodo.trim()) ? p.apodo.trim() : p.nombre} 
                                      className="w-full h-full object-cover object-top" 
                                      crossOrigin="anonymous"
                                      referrerPolicy="no-referrer"
                                    />
                                  ) : (
                                    <span className={`w-full h-full flex items-center justify-center font-black text-xs ${
                                      isSelected ? 'bg-green-600 text-white' : 'bg-slate-800 text-slate-300'
                                    }`}>
                                      {p.dorsal || '•'}
                                    </span>
                                  )}
                                </div>

                                {/* Main Info Container */}
                                <div className="flex-1 min-w-0 space-y-1">
                                  {/* Line 1: Dorsal + Nombre + Apodo */}
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="font-mono font-black text-xs text-amber-400">#{p.dorsal || '•'}</span>
                                    {editingPlayerApodoId === p.id ? (
                                      <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                                        <input
                                          type="text"
                                          value={tempApodoText}
                                          onChange={(e) => setTempApodoText(e.target.value)}
                                          placeholder="Apodo cartel..."
                                          className="bg-slate-950 border border-amber-400 px-1.5 py-0.5 text-xs text-white rounded font-bold uppercase w-28 focus:outline-none"
                                          autoFocus
                                          onKeyDown={(e) => {
                                            if (e.key === 'Enter') handleSavePlayerApodo(p.id, tempApodoText);
                                            if (e.key === 'Escape') setEditingPlayerApodoId(null);
                                          }}
                                        />
                                        <button
                                          type="button"
                                          onClick={() => handleSavePlayerApodo(p.id, tempApodoText)}
                                          className="bg-amber-500 hover:bg-amber-400 text-slate-950 text-[10px] font-black px-1.5 py-0.5 rounded cursor-pointer"
                                        >
                                          ✓
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setEditingPlayerApodoId(null)}
                                          className="text-slate-400 hover:text-white text-[10px] px-1 cursor-pointer"
                                        >
                                          ✕
                                        </button>
                                      </div>
                                    ) : (
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="font-black text-xs text-white uppercase tracking-tight">
                                          {(p.apodo && p.apodo.trim()) ? p.apodo.trim() : p.nombre}
                                        </span>
                                        <span className="text-[10px] text-slate-400 font-normal truncate max-w-[140px] sm:max-w-none">
                                          ({p.nombre} {p.apellidos})
                                        </span>
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setEditingPlayerApodoId(p.id);
                                            setTempApodoText(p.apodo || p.nombre || '');
                                          }}
                                          className="text-[9px] text-amber-300 hover:text-amber-200 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 px-1 py-0.2 rounded font-bold transition-colors cursor-pointer"
                                          title="Editar apodo para el cartel de convocatoria"
                                        >
                                          ✏️
                                        </button>
                                      </div>
                                    )}
                                  </div>

                                  {/* Line 2: Posición + Estado Sanción / Disponibilidad */}
                                  <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                                    <span className="text-[9px] text-slate-400 uppercase font-bold tracking-wide">
                                      {p.posicion || (isFemaleTeam ? 'Jugadora' : 'Jugador')}
                                    </span>
                                    <span className="text-slate-600">•</span>

                                    {/* Sanction Status Pill */}
                                    {stats.estaSancionado ? (
                                      <span 
                                        className="inline-flex items-center gap-1 bg-red-500/25 text-red-300 border border-red-500/50 text-[9px] font-black px-1.5 py-0.5 rounded shadow-sm animate-pulse"
                                        title={`${stats.motivoSancion} - ¡Peligro de alineación indebida!`}
                                      >
                                        <AlertTriangle className="w-2.5 h-2.5 text-red-400 shrink-0" />
                                        <span>🚫 SANCIONADO ({stats.partidosSancion} {stats.partidosSancion === 1 ? 'part.' : 'part.'})</span>
                                      </span>
                                    ) : stats.esApercibido ? (
                                      <span 
                                        className="inline-flex items-center gap-1 bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[9px] font-black px-1.5 py-0.5 rounded"
                                        title="Apercibido de sanción: acumula 4 tarjetas amarillas (a 1 del ciclo federativo)"
                                      >
                                        <AlertCircle className="w-2.5 h-2.5 text-amber-400 shrink-0" />
                                        <span>⚠️ APERCIBIDO (4 🟨)</span>
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center gap-0.5 bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[9px] font-semibold px-1.5 py-0.5 rounded">
                                        <Check className="w-2.5 h-2.5 shrink-0" />
                                        <span>🟢 Disponible</span>
                                      </span>
                                    )}

                                    {/* Coach Quick Gavel / Edit Sanction Button */}
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSanctionModalPlayer(p);
                                        setSanctionModalPartidos(stats.partidosSancion);
                                        setSanctionModalMotivo(stats.motivoSancion || 'Acumulación de 5 tarjetas amarillas (Ciclo RFFM)');
                                        setSanctionModalAmarillas(stats.amarillas);
                                      }}
                                      className="text-[9px] text-slate-400 hover:text-amber-300 hover:bg-slate-800 px-1 py-0.5 rounded border border-transparent hover:border-slate-700 transition-colors cursor-pointer flex items-center gap-0.5"
                                      title="Ajustar sanción o tarjetas de este jugador/a"
                                    >
                                      <span>⚖️ Gestionar</span>
                                    </button>
                                  </div>

                                  {/* Line 3: 5 Métricas Clave (Tarjetas Amarillas, Goles Actas, Minutos Liga, Convocatorias, Titularidades) */}
                                  <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                                    {/* Tarjetas Amarillas */}
                                    <span 
                                      className={`inline-flex items-center gap-1 text-[9px] font-black px-1.5 py-0.5 rounded border transition-colors ${
                                        stats.amarillas >= 5 
                                          ? 'bg-red-500/20 text-red-300 border-red-500/40' 
                                          : stats.amarillas === 4 
                                            ? 'bg-amber-500/25 text-amber-300 border-amber-500/50' 
                                            : stats.amarillas > 0 
                                              ? 'bg-yellow-500/15 text-yellow-300 border-yellow-500/30' 
                                              : 'bg-slate-800/60 text-slate-400 border-slate-700/60'
                                      }`}
                                      title={`${stats.amarillas} tarjetas amarillas acumuladas en Liga / Actas RFFM`}
                                    >
                                      <span>🟨 {stats.amarillas} {stats.amarillas === 1 ? 'amarilla' : 'amarillas'}</span>
                                    </span>

                                    {/* Goles Oficiales en Actas */}
                                    {stats.goles > 0 && (
                                      <span 
                                        className="inline-flex items-center gap-1 text-[9px] font-black px-1.5 py-0.5 rounded border bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                                        title={`${stats.goles} goles anotados en actas oficiales federativas`}
                                      >
                                        <span>⚽ {stats.goles} {stats.goles === 1 ? 'gol' : 'goles'}</span>
                                      </span>
                                    )}

                                    {/* Minutos jugados en Liga */}
                                    <span 
                                      className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded border bg-blue-500/15 text-blue-300 border-blue-500/30"
                                      title={`${stats.minutosLiga} minutos jugados en competición de Liga`}
                                    >
                                      <span>⏱️ {stats.minutosLiga}'</span>
                                    </span>

                                    {/* Convocatorias en Liga */}
                                    <span 
                                      className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded border bg-slate-800 text-slate-300 border-slate-700"
                                      title={`${stats.convocatorias} convocatorias en Liga`}
                                    >
                                      <span>📋 {stats.convocatorias} conv.</span>
                                    </span>

                                    {/* Titularidades */}
                                    <span 
                                      className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded border bg-amber-500/10 text-amber-300 border-amber-500/25"
                                      title={`${stats.titularidades} partidos como titular`}
                                    >
                                      <span>⭐ {stats.titularidades} tit.</span>
                                    </span>

                                    {/* Suplencias */}
                                    <span 
                                      className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded border bg-cyan-500/10 text-cyan-300 border-cyan-500/25"
                                      title={`${stats.suplencias} partidos iniciados como suplente`}
                                    >
                                      <span>🔄 {stats.suplencias} supl.</span>
                                    </span>
                                  </div>
                                </div>
                              </div>

                              {/* Right: Checkbox */}
                              <div className="shrink-0 pt-1">
                                {isSelected ? (
                                  <CheckSquare className="w-5 h-5 text-green-400 fill-green-950" />
                                ) : (
                                  <Square className="w-5 h-5 text-slate-600 hover:text-slate-400" />
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })
                  )}
                </div>
              </div>

              {/* Col 2: Logística y Detalles del Encuentro (3 Cols) */}
              <div className="lg:col-span-3 bg-slate-950/50 border border-slate-850 p-4 rounded-2xl flex flex-col justify-between space-y-4">
                <div>
                  <div className="flex items-center gap-2 border-b border-slate-800 pb-2 mb-3">
                    <Shirt className="w-4 h-4 text-blue-400" />
                    <span className="text-xs font-extrabold text-white uppercase tracking-wider">Datos de Citación del Partido</span>
                  </div>

                  <div className="space-y-3.5 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] font-extrabold text-amber-400 uppercase block mb-1">⏰ Hora Partido</label>
                        <div className="w-full bg-amber-500/10 border border-amber-500/20 text-amber-300 font-extrabold rounded-xl px-3 py-2 text-xs flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span>{convHoraText}</span>
                        </div>
                      </div>

                      <div>
                        <label className="text-[10px] font-extrabold text-green-400 uppercase block mb-1">⏱️ Hora Citación</label>
                        <input
                          type="text"
                          value={citacionHora}
                          onChange={(e) => {
                            setCitacionHora(e.target.value);
                            setIsMsgCustomEdited(false);
                          }}
                          placeholder="Ej. 17:45 h (1h 15m antes)"
                          className="w-full bg-slate-900 border border-slate-800 text-white rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-green-500 font-bold"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="text-[10px] font-extrabold text-slate-300 uppercase block mb-1">Lugar / Campo de Juego</label>
                      <textarea
                        rows={2}
                        value={citacionLugar}
                        onChange={(e) => {
                          setCitacionLugar(e.target.value);
                          setIsMsgCustomEdited(false);
                        }}
                        placeholder="Ej. Campo Municipal (Principal)"
                        className="w-full bg-slate-900 border border-slate-800 text-white rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-green-500 font-medium leading-normal resize-y"
                      />
                    </div>

                    <div>
                      <label className="text-[10px] font-extrabold text-slate-300 uppercase block mb-1">Indumentaria / Equipación</label>
                      <textarea
                        rows={2}
                        value={citacionEquipacion}
                        onChange={(e) => {
                          setCitacionEquipacion(e.target.value);
                          setIsMsgCustomEdited(false);
                        }}
                        placeholder="Ej. 1ª Equipación Oficial + Chándal"
                        className="w-full bg-slate-900 border border-slate-800 text-white rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-green-500 font-medium leading-normal resize-y"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[10px] font-extrabold text-blue-400 uppercase block">
                          🔥 Mensaje Emotivo / Motivacional (Pie de Cartel & WhatsApp)
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            const randomPhrase = MOTIVATIONAL_PHRASES[Math.floor(Math.random() * MOTIVATIONAL_PHRASES.length)];
                            setCitacionMensajeMotivacional(randomPhrase);
                            setIsMsgCustomEdited(false);
                            toast.success('¡Frase motivacional actualizada!');
                          }}
                          className="text-[10px] font-bold text-sky-300 hover:text-white bg-sky-500/20 hover:bg-sky-500/30 px-2 py-0.5 rounded-md border border-sky-500/30 transition-colors flex items-center gap-1"
                        >
                          <span>🎲 Cambiar frase</span>
                        </button>
                      </div>
                      <input
                        type="text"
                        value={citacionMensajeMotivacional}
                        onChange={(e) => {
                          setCitacionMensajeMotivacional(e.target.value);
                          setIsMsgCustomEdited(false);
                        }}
                        placeholder="Ej. ¡Orgullo, pasión y corazón en cada balón!"
                        className="w-full bg-slate-900 border border-slate-800 text-blue-200 rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-blue-500 font-bold"
                      />
                    </div>

                    <div>
                      <label className="text-[10px] font-extrabold text-slate-300 uppercase block mb-1">Observaciones / Indicaciones para el Equipo</label>
                      <textarea
                        rows={6}
                        value={citacionNotas}
                        onChange={(e) => {
                          setCitacionNotas(e.target.value);
                          setIsMsgCustomEdited(false);
                        }}
                        placeholder="Indicaciones de puntualidad, confirmación de asistencia..."
                        className="w-full bg-slate-900 border border-slate-800 text-white rounded-xl p-3 text-xs focus:outline-none focus:border-green-500 font-medium leading-relaxed resize-y"
                      />
                    </div>
                  </div>
                </div>

                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setIsMsgCustomEdited(false);
                    toast.success('Plantilla de WhatsApp actualizada con los datos introducidos.');
                  }}
                  className="w-full border-slate-800 text-slate-300 hover:text-white text-[10px] font-extrabold uppercase py-2"
                >
                  Regenerar Plantilla WhatsApp
                </Button>
              </div>

              {/* Col 3: Vista Previa y Envío WhatsApp (4 Cols) */}
              <div className="lg:col-span-4 bg-slate-950/50 border border-slate-850 p-4.5 rounded-2xl flex flex-col justify-between space-y-3">
                <div>
                  <div className="flex items-center justify-between border-b border-slate-800 pb-2 mb-3">
                    <div className="flex items-center gap-2">
                      <FileText className="w-4 h-4 text-emerald-400" />
                      <span className="text-xs font-extrabold text-white uppercase tracking-wider">Plantilla WhatsApp Corporativa</span>
                    </div>
                    <span className="text-[9px] bg-cyan-500/20 text-cyan-300 font-black px-2 py-0.5 rounded-full border border-cyan-400/30">
                      GESTIÓN GLOBAL DE EQUIPO
                    </span>
                  </div>

                  <p className="text-[10px] text-slate-400 mb-2">
                    Visualiza y personaliza el texto corporativo antes de enviarlo al grupo de WhatsApp del equipo:
                  </p>

                  <textarea
                    rows={15}
                    value={whatsappMsgText}
                    onChange={(e) => {
                      setWhatsappMsgText(e.target.value);
                      setIsMsgCustomEdited(true);
                    }}
                    className="w-full bg-slate-900 border border-slate-800 text-slate-100 font-mono text-[11px] p-3 rounded-2xl focus:outline-none focus:border-green-500 leading-relaxed resize-y"
                  />
                </div>

                {/* WhatsApp Direct Share Action Buttons */}
                <div className="space-y-2 pt-2 border-t border-slate-800">
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(whatsappMsgText);
                        toast.success('¡Mensaje copiado al portapapeles!');
                      }}
                      className="bg-slate-800 hover:bg-slate-700 text-white text-[11px] font-bold uppercase rounded-xl flex items-center justify-center gap-1.5 h-9"
                    >
                      <Copy className="w-3.5 h-3.5 text-sky-400" />
                      <span>Copiar Texto</span>
                    </Button>

                    <Button
                      type="button"
                      onClick={() => {
                        const url = `https://api.whatsapp.com/send?text=${encodeURIComponent(whatsappMsgText)}`;
                        window.open(url, '_blank');
                        toast.success('Abriendo WhatsApp App...');
                      }}
                      className="bg-green-600 hover:bg-green-500 text-white text-[11px] font-bold uppercase rounded-xl flex items-center justify-center gap-1.5 h-9 shadow-lg shadow-green-950"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>WhatsApp App</span>
                    </Button>
                  </div>

                  <Button
                    type="button"
                    onClick={() => setActiveConvocatoriaTab('fifa')}
                    className="w-full bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-black uppercase rounded-xl flex items-center justify-center gap-1.5 h-9 shadow-md"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Ver / Descargar Cartel FIFA (PDF)</span>
                  </Button>
                </div>
              </div>

            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="p-4 border-t border-slate-800 flex items-center justify-between bg-slate-950 shrink-0">
          <p className="text-[10px] text-slate-500 italic hidden sm:block">
            Los cambios en la lista de convocadas y citación se guardarán en la ficha del partido.
          </p>

          <div className="flex gap-2 ml-auto">
            <Button 
              type="button" 
              variant="outline" 
              onClick={() => setShowConvocatoriaModal(null)}
              className="text-xs border-slate-800 text-slate-400 hover:text-white rounded-xl"
            >
              Cancelar
            </Button>
            <Button 
              type="button" 
              onClick={handleSaveConvocatoria}
              className="text-xs bg-green-600 hover:bg-green-500 text-white font-extrabold uppercase rounded-xl flex items-center gap-1.5 shadow-lg shadow-green-950"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Guardar Convocatoria</span>
            </Button>
          </div>
        </div>

      </div>
    </div>
  );
})()}

      {/* Edit Match Modal */}
      {editingMatch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm overflow-y-auto">
          <form onSubmit={handleSaveEditMatch} className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-2xl my-8 overflow-hidden shadow-2xl animate-in fade-in duration-200">
            {/* Modal Header */}
            <div className="p-6 border-b border-slate-800 flex items-center justify-between bg-slate-950/80">
              <div className="flex items-center gap-2">
                <Pencil className="w-5 h-5 text-blue-400" />
                <h3 className="font-extrabold text-white text-base uppercase tracking-tight">
                  Modificar / Editar Partido
                </h3>
              </div>
              <button 
                type="button"
                onClick={() => setEditingMatch(null)}
                className="text-slate-400 hover:text-white cursor-pointer text-lg font-bold"
              >
                ✕
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 space-y-5">
              <div className="bg-blue-950/30 border border-blue-800/40 rounded-2xl p-3.5 text-xs text-blue-300 flex items-center gap-2">
                <Trophy className="w-4 h-4 text-blue-400 shrink-0" />
                <span>Modifica los datos del encuentro. Se sincronizarán en Supabase y en el calendario de partidos.</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-bold text-slate-400 uppercase tracking-wider block">
                      Equipo Rival *
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setCrestModalTargetRival(editingMatch.rival);
                        setShowRivalCrestsModal(true);
                      }}
                      className="text-[10px] text-cyan-400 hover:text-cyan-300 font-bold hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <Upload className="w-3 h-3" />
                      <span>Subir/Cambiar Escudo</span>
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    {editingMatch.rival && (
                      <RivalBadge 
                        rivalName={editingMatch.rival} 
                        fallbackCrestUrl={
                          (editingMatch.estadisticas as any)?.rffm_meta?.source === 'rffm_calendar'
                            ? editingMatch.tipo === 'Local'
                              ? (editingMatch.estadisticas as any)?.rffm_meta?.escudoVisitante
                              : (editingMatch.estadisticas as any)?.rffm_meta?.escudoLocal
                            : undefined
                        }
                        size="sm" 
                        onUploadClick={() => {
                          setCrestModalTargetRival(editingMatch.rival);
                          setShowRivalCrestsModal(true);
                        }}
                      />
                    )}
                    <input 
                      type="text" 
                      required
                      value={editingMatch.rival}
                      onChange={(e) => setEditingMatch({ ...editingMatch, rival: e.target.value })}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all font-semibold"
                      placeholder="Ej. A.D. Arganda"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-400 uppercase tracking-wider block mb-1">
                    Fecha del Partido {(editingMatch.estadisticas as any)?.rffm_meta?.source === 'rffm_calendar' ? '' : '*'}
                  </label>
                  <input 
                    type="date" 
                    required={(editingMatch.estadisticas as any)?.rffm_meta?.source !== 'rffm_calendar'}
                    value={/^\d{4}-\d{2}-\d{2}$/.test(editingMatch.fecha || '') ? editingMatch.fecha : ''}
                    onChange={(e) => setEditingMatch({ ...editingMatch, fecha: e.target.value || 'Pendiente' })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all font-semibold"
                  />
                  {editingMatch.fecha === 'Pendiente' && (
                    <span className="text-[10px] text-amber-400 font-semibold mt-1 block">
                      Fecha pendiente en calendario RFFM (opcional hasta confirmación).
                    </span>
                  )}
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-400 uppercase tracking-wider block mb-1">
                    Hora del Partido {(editingMatch.estadisticas as any)?.rffm_meta?.source === 'rffm_calendar' ? '' : '*'}
                  </label>
                  <input 
                    type="time" 
                    required={(editingMatch.estadisticas as any)?.rffm_meta?.source !== 'rffm_calendar'}
                    value={editingMatch.hora || ''}
                    onChange={(e) => {
                      const newHora = e.target.value;
                      setEditingMatch({
                        ...editingMatch,
                        hora: newHora,
                        hora_citacion: calculateDefaultCitacionHora(newHora)
                      });
                    }}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all font-semibold"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-200 uppercase tracking-wider block mb-1">
                    Localía
                  </label>
                  <select 
                    value={editingMatch.tipo}
                    onChange={(e) => setEditingMatch({ ...editingMatch, tipo: e.target.value as any })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all font-semibold cursor-pointer"
                  >
                    <option value="Local">
                      {(editingMatch.estadisticas as any)?.rffm_meta?.ourRffmTeamName
                        ? `Local (${(editingMatch.estadisticas as any).rffm_meta.ourRffmTeamName})`
                        : 'Local (Gestión global de equipo)'}
                    </option>
                    <option value="Visitante">Visitante (Fuera)</option>
                  </select>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-200 uppercase tracking-wider block mb-1">
                    Competición
                  </label>
                  <select 
                    value={editingMatch.competicion}
                    onChange={(e) => setEditingMatch({ ...editingMatch, competicion: e.target.value as any })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all font-semibold cursor-pointer"
                  >
                    <option value="Liga">Liga</option>
                    <option value="Copa">Copa</option>
                    <option value="Amistoso">Amistoso</option>
                  </select>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-200 uppercase tracking-wider block mb-1">
                    Estado del Partido
                  </label>
                  <select 
                    value={editingMatch.estado}
                    onChange={(e) => setEditingMatch({ ...editingMatch, estado: e.target.value as any })}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all font-semibold cursor-pointer"
                  >
                    <option value="Programado">Programado</option>
                    <option value="Finalizado">Finalizado / Jugado</option>
                  </select>
                </div>
              </div>

              {/* Logística & Citación extra fields */}
              <div className="space-y-4 pt-2 border-t border-slate-800">
                <h4 className="text-xs font-extrabold uppercase text-white tracking-wider flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-red-400" />
                  <span>Ubicación y Datos de Citación</span>
                </h4>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="text-[11px] font-bold text-slate-200 uppercase tracking-wider">Lugar / Campo de Juego</label>
                    <input 
                      type="text" 
                      value={editingMatch.lugar || ''}
                      onChange={(e) => setEditingMatch({ ...editingMatch, lugar: e.target.value })}
                      className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1"
                      placeholder="Ej. Campo Municipal"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-200 uppercase tracking-wider">Hora de Citación</label>
                    <input 
                      type="text" 
                      value={editingMatch.hora_citacion || ''}
                      onChange={(e) => setEditingMatch({ ...editingMatch, hora_citacion: e.target.value })}
                      className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1"
                      placeholder="Ej. 11:00 h (1h 15m antes)"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="text-[11px] font-bold text-slate-200 uppercase tracking-wider">Indumentaria / Equipación</label>
                    <input 
                      type="text" 
                      value={editingMatch.equipacion || ''}
                      onChange={(e) => setEditingMatch({ ...editingMatch, equipacion: e.target.value })}
                      className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1"
                      placeholder="Ej. 1ª Equipación Oficial (Camiseta Azul) + Chándal"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="text-[11px] font-bold text-slate-200 uppercase tracking-wider">Observaciones y Notas Tácticas</label>
                    <textarea 
                      value={editingMatch.observaciones || ''}
                      onChange={(e) => setEditingMatch({ ...editingMatch, observaciones: e.target.value })}
                      className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1 h-16"
                      placeholder={`Instrucciones para ${isFemaleTeam ? 'las jugadoras' : 'los jugadores'}, recomendación de llegada, etc.`}
                    />
                  </div>
                </div>
              </div>

              {editingMatch.estado === 'Finalizado' && (
                <div className="space-y-4 pt-2 border-t border-slate-800">
                  <h4 className="text-xs font-extrabold uppercase text-white tracking-wider flex items-center gap-1.5">
                    <ClipboardList className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Resultado y Marcador</span>
                  </h4>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="text-[11px] font-semibold text-slate-400">Goles a Favor</label>
                      <input 
                        type="number" 
                        min="0"
                        value={editingMatch.goles_favor ?? 0}
                        onChange={(e) => setEditingMatch({ ...editingMatch, goles_favor: parseInt(e.target.value) || 0 })}
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1"
                      />
                    </div>

                    <div>
                      <label className="text-[11px] font-semibold text-slate-400">Goles en Contra</label>
                      <input 
                        type="number" 
                        min="0"
                        value={editingMatch.goles_contra ?? 0}
                        onChange={(e) => setEditingMatch({ ...editingMatch, goles_contra: parseInt(e.target.value) || 0 })}
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="text-[11px] font-semibold text-slate-400">Resumen del Acta / Comentarios</label>
                      <textarea 
                        value={editingMatch.acta || ''}
                        onChange={(e) => setEditingMatch({ ...editingMatch, acta: e.target.value })}
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1 h-16"
                        placeholder="Resumen del partido..."
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Espacio para Feedback Post-Partido */}
              <div className="bg-purple-950/20 border border-purple-500/30 rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <MessageSquareQuote className="w-4 h-4 text-purple-400" />
                    <span className="text-xs font-black uppercase text-white tracking-wider">
                      Feedback y Análisis Post-Partido
                    </span>
                  </div>
                  {editingMatch.feedback_post_partido && (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                      ✓ Registrado ({editingMatch.feedback_post_partido.valoracion_general})
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-300">
                  Registra las sensaciones del míster, análisis de fases (ofensiva/defensiva), objetivos de entrenamiento semanal y mensaje para WhatsApp.
                </p>
                <Button
                  type="button"
                  onClick={() => {
                    setShowFeedbackModalMatch(editingMatch);
                  }}
                  className="w-full bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-bold text-xs h-9 rounded-xl gap-2 shadow-md cursor-pointer"
                >
                  <MessageSquareQuote className="w-4 h-4" />
                  <span>{editingMatch.feedback_post_partido ? 'Editar Feedback Post-Partido Completo' : 'Crear Feedback Post-Partido'}</span>
                </Button>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-6 border-t border-slate-800 bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
              <Button
                type="button"
                onClick={() => {
                  setShowMatchdayPosterModal(editingMatch);
                }}
                className="text-xs font-black bg-gradient-to-r from-amber-400 to-amber-500 hover:from-amber-300 hover:to-amber-400 text-slate-950 rounded-xl cursor-pointer flex items-center gap-1.5 shadow-md h-10 px-4"
                title="Generar Cartel FIFA MATCHDAY con los datos actuales de este partido"
              >
                <Flame className="w-3.5 h-3.5 fill-current text-slate-950" />
                <span>Ver Cartel FIFA MATCHDAY</span>
              </Button>

              <div className="flex items-center gap-3">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setEditingMatch(null)}
                  className="text-xs font-bold border-slate-800 text-slate-300 hover:bg-slate-800 rounded-xl cursor-pointer"
                >
                  Cancelar
                </Button>
                <Button
                  type="submit"
                  className="text-xs font-black uppercase bg-blue-600 hover:bg-blue-500 text-white rounded-xl gap-2 cursor-pointer shadow-lg shadow-blue-600/20 px-5 h-10"
                >
                  <Save className="w-4 h-4" />
                  <span>Guardar Cambios</span>
                </Button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Plan de Partido & IA Táctica Modal */}
      {showPlanPartidoModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md overflow-y-auto">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-4xl my-8 overflow-hidden shadow-2xl animate-in fade-in duration-200 text-white">
            
            {/* Modal Header */}
            <div className="p-6 border-b border-slate-800 flex items-center justify-between bg-slate-950/80">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center">
                  <Presentation className="w-5 h-5 text-amber-400" />
                </div>
                <div>
                  <h3 className="font-extrabold text-white text-base uppercase tracking-tight flex items-center gap-2">
                    <span>Plan de Partido & Contra-Estrategia IA</span>
                    <span className="bg-amber-500/20 text-amber-300 text-[10px] font-black px-2 py-0.5 rounded-full border border-amber-500/30">
                      GEMINI AI
                    </span>
                  </h3>
                  <p className="text-xs text-slate-400 font-medium">
                    {selectedTeam} {planRivalName ? `vs ${planRivalName}` : '• Selección de Sistema Rival & Contra-Medidas'}
                  </p>
                </div>
              </div>

              <button 
                type="button"
                onClick={() => setShowPlanPartidoModal(null)}
                className="text-slate-400 hover:text-white text-lg font-bold w-8 h-8 rounded-xl bg-slate-800 flex items-center justify-center cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 space-y-6 max-h-[75vh] overflow-y-auto">
              
              {/* Rival Setup Block */}
              <div className="bg-slate-950/60 p-5 rounded-2xl border border-slate-800 space-y-4">
                <h4 className="text-xs font-black text-amber-400 uppercase tracking-wider flex items-center gap-2 border-b border-slate-800 pb-2">
                  <Target className="w-4 h-4 text-amber-400" />
                  <span>1. Configuración del Encuentro y Sistema Rival</span>
                </h4>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] font-bold text-slate-400 uppercase">Equipo Rival</label>
                      <button
                        type="button"
                        onClick={() => {
                          setCrestModalTargetRival(planRivalName);
                          setShowRivalCrestsModal(true);
                        }}
                        className="text-[10px] text-cyan-400 hover:text-cyan-300 font-bold hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <Upload className="w-3 h-3" />
                        <span>Escudo</span>
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      {planRivalName && (
                        <RivalBadge 
                          rivalName={planRivalName} 
                          fallbackCrestUrl={
                            (showPlanPartidoModal.estadisticas as any)?.rffm_meta?.source === 'rffm_calendar'
                              ? showPlanPartidoModal.tipo === 'Local'
                                ? (showPlanPartidoModal.estadisticas as any)?.rffm_meta?.escudoVisitante
                                : (showPlanPartidoModal.estadisticas as any)?.rffm_meta?.escudoLocal
                              : undefined
                          }
                          size="sm" 
                          onUploadClick={() => {
                            setCrestModalTargetRival(planRivalName);
                            setShowRivalCrestsModal(true);
                          }}
                        />
                      )}
                      <div className="flex-1 space-y-1.5">
                        <select
                          value={
                            currentRivals.find(r => 
                              !r.isMyTeam && (
                                r.shortName.toLowerCase() === planRivalName.toLowerCase() ||
                                r.name.toLowerCase() === planRivalName.toLowerCase()
                              )
                            )?.id || (planRivalName ? 'custom' : '')
                          }
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === 'custom') {
                              // allow custom typing
                            } else if (val) {
                              const found = currentRivals.find(r => r.id === val);
                              if (found) setPlanRivalName(found.shortName);
                            }
                          }}
                          className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2 text-xs text-white focus:outline-none focus:border-amber-500 font-bold cursor-pointer"
                        >
                          <option value="">-- Seleccionar Rival ({currentConfig.categoryName}) --</option>
                          <optgroup label={`🏆 Rivales Oficiales (${currentConfig.categoryName})`}>
                            {currentRivals.filter(r => !r.isMyTeam).map(r => (
                              <option key={r.id} value={r.id}>
                                {r.shortName} — {r.name}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="⚡ Otro / Amistoso">
                            <option value="custom">✏️ Escribir otro rival manualmente...</option>
                          </optgroup>
                        </select>
                        <input 
                          type="text"
                          value={planRivalName}
                          onChange={(e) => setPlanRivalName(e.target.value)}
                          placeholder="O escribe el nombre del rival..."
                          className="w-full bg-slate-900/80 border border-slate-800 rounded-lg p-2 text-xs text-white focus:outline-none focus:border-amber-500 font-bold placeholder:text-slate-600"
                        />
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-400 uppercase">Sistema / Formación del Rival *</label>
                    <select
                      value={planRivalSystem}
                      onChange={(e) => setPlanRivalSystem(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-amber-500 mt-1 font-bold cursor-pointer"
                    >
                      <option value="1-4-4-2">1-4-4-2 (Doble pivote plano)</option>
                      <option value="1-4-3-3">1-4-3-3 (Pivote y 2 interiores)</option>
                      <option value="1-4-2-3-1">1-4-2-3-1 (Doble pivote y enganche)</option>
                      <option value="1-3-5-2">1-3-5-2 / 1-5-3-2 (3 Centrales y carrileros)</option>
                      <option value="1-3-4-3">1-3-4-3 (Rombo / Tridente ofensivo)</option>
                      <option value="1-4-1-4-1">1-4-1-4-1 (Bloque denso)</option>
                      <option value="1-4-5-1">1-4-5-1 (Pivote defensivo)</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-400 uppercase">Nuestro Sistema Inicial</label>
                    <select
                      value={planMySystem}
                      onChange={(e) => setPlanMySystem(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-amber-500 mt-1 font-bold cursor-pointer"
                    >
                      <option value="1-4-3-3">1-4-3-3 (Recomendado habitual)</option>
                      <option value="1-4-2-3-1">1-4-2-3-1 (Equilibrio con mediapunta)</option>
                      <option value="1-4-4-2">1-4-4-2 (Doble punta)</option>
                      <option value="1-3-5-2">1-3-5-2 (Carrileros largos)</option>
                      <option value="1-5-3-2">1-5-3-2 (Bloque sólido)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-400 uppercase">Estilo / Fortalezas del Rival (Opcional)</label>
                  <textarea
                    value={planRivalNotes}
                    onChange={(e) => setPlanRivalNotes(e.target.value)}
                    placeholder="Ej. Salen jugando desde atrás por bajo, sus dos bandas son muy veloces en contraataque, sufren en balones colgados al área..."
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-amber-500 mt-1 h-14"
                  />
                </div>

                {/* Gemini AI Trigger Button */}
                <Button
                  onClick={handleGenerateAiTacticsInPartidos}
                  disabled={isAnalyzingTactics}
                  className="w-full bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-black uppercase text-xs tracking-wider py-3 h-11 rounded-xl shadow-lg flex items-center justify-center gap-2 cursor-pointer transition-all"
                >
                  <Sparkles className="w-4 h-4 text-slate-950 fill-current animate-bounce" />
                  <span>
                    {isAnalyzingTactics 
                      ? 'Analizando con IA Gemini y calculando contra-sistema...' 
                      : `✨ Asesor Táctico IA (Gemini): Calcular cómo contra-restar el ${planRivalSystem}`
                    }
                  </span>
                </Button>
              </div>

              {/* AI Advice Output Display */}
              {planTacticalAdvice && (
                <div className="space-y-5 animate-in fade-in slide-in-from-bottom-2 duration-300">
                  
                  {/* System Recommendation Banner */}
                  <div className="bg-gradient-to-r from-amber-950/40 via-slate-900 to-slate-950 border border-amber-500/40 p-5 rounded-2xl flex flex-col md:flex-row items-start md:items-center justify-between gap-4 shadow-xl">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <ShieldCheck className="w-5 h-5 text-amber-400" />
                        <span className="text-xs font-black uppercase text-amber-400 tracking-wider">Sistema Contra-Estrategia Recomendado por la IA</span>
                      </div>
                      <div className="text-2xl font-black text-white flex items-center gap-3">
                        <span>{planTacticalAdvice.sistemaRecomendado}</span>
                        <span className="text-xs font-bold text-slate-400 bg-slate-800 px-3 py-1 rounded-full uppercase border border-slate-700">
                          Contra el {planRivalSystem} rival
                        </span>
                      </div>
                    </div>

                    <Button
                      type="button"
                      onClick={() => {
                        setPlanMySystem(planTacticalAdvice.sistemaRecomendado);
                        toast.success(`Sistema adaptado a ${planTacticalAdvice.sistemaRecomendado}`);
                      }}
                      className="bg-amber-500 text-slate-950 font-extrabold text-xs uppercase px-4 h-9 rounded-xl hover:bg-amber-400 cursor-pointer"
                    >
                      Aplicar {planTacticalAdvice.sistemaRecomendado}
                    </Button>
                  </div>

                  {/* Neutralization Rationale */}
                  <div className="bg-slate-950/60 p-4 rounded-2xl border border-slate-800 space-y-2">
                    <h5 className="text-xs font-black uppercase text-amber-400 flex items-center gap-1.5">
                      <Zap className="w-4 h-4 text-amber-400" />
                      <span>Análisis Táctico de Neutralización (¿Por qué este sistema?)</span>
                    </h5>
                    <p className="text-xs text-slate-300 leading-relaxed font-medium whitespace-pre-wrap">
                      {planTacticalAdvice.razonamientoSistema}
                    </p>
                  </div>

                  {/* Objectives & Rival Strengths Grid */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="bg-slate-950/60 p-4 rounded-2xl border border-slate-800 space-y-2">
                      <h5 className="text-xs font-black uppercase text-emerald-400 flex items-center gap-1.5">
                        <Target className="w-4 h-4 text-emerald-400" />
                        <span>Objetivos Tácticos Clave</span>
                      </h5>
                      <ul className="space-y-1.5 text-xs text-slate-300">
                        {Array.isArray(planTacticalAdvice.objetivosTacticos) ? (
                          planTacticalAdvice.objetivosTacticos.map((obj, i) => (
                            <li key={i} className="flex items-start gap-2 bg-slate-900/80 p-2 rounded-lg border border-slate-800/80">
                              <span className="text-emerald-400 font-bold">•</span>
                              <span>{obj}</span>
                            </li>
                          ))
                        ) : (
                          <p className="text-xs text-slate-300 whitespace-pre-wrap">{planTacticalAdvice.objetivosTacticos}</p>
                        )}
                      </ul>
                    </div>

                    <div className="bg-slate-950/60 p-4 rounded-2xl border border-slate-800 space-y-2">
                      <h5 className="text-xs font-black uppercase text-rose-400 flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 text-rose-400" />
                        <span>Vigilancias & Peligros del Rival</span>
                      </h5>
                      <ul className="space-y-1.5 text-xs text-slate-300">
                        {Array.isArray(planTacticalAdvice.puntosFuertesRival) ? (
                          planTacticalAdvice.puntosFuertesRival.map((pt, i) => (
                            <li key={i} className="flex items-start gap-2 bg-slate-900/80 p-2 rounded-lg border border-slate-800/80">
                              <span className="text-rose-400 font-bold">•</span>
                              <span>{pt}</span>
                            </li>
                          ))
                        ) : (
                          <p className="text-xs text-slate-300 whitespace-pre-wrap">{planTacticalAdvice.puntosFuertesRival}</p>
                        )}
                      </ul>
                    </div>
                  </div>

                  {/* Lineup & Role Instructions */}
                  <div className="bg-slate-950/60 p-4 rounded-2xl border border-slate-800 space-y-2">
                    <h5 className="text-xs font-black uppercase text-blue-400 flex items-center gap-1.5">
                      <Users className="w-4 h-4 text-blue-400" />
                      <span>Instrucciones Específicas por Puesto</span>
                    </h5>
                    <textarea
                      value={planTacticalAdvice.instruccionesPorPuesto}
                      onChange={(e) => setPlanTacticalAdvice({...planTacticalAdvice, instruccionesPorPuesto: e.target.value})}
                      className="w-full bg-slate-900 border border-slate-800 rounded-xl p-3 text-xs text-slate-200 focus:outline-none focus:border-amber-500 h-24"
                    />
                  </div>

                  {/* ABP / Set Pieces */}
                  <div className="bg-slate-950/60 p-4 rounded-2xl border border-slate-800 space-y-2">
                    <h5 className="text-xs font-black uppercase text-orange-400 flex items-center gap-1.5">
                      <Award className="w-4 h-4 text-orange-400" />
                      <span>Estrategia a Balón Parado (ABP)</span>
                    </h5>
                    <textarea
                      value={planTacticalAdvice.estrategiaBalonParado}
                      onChange={(e) => setPlanTacticalAdvice({...planTacticalAdvice, estrategiaBalonParado: e.target.value})}
                      className="w-full bg-slate-900 border border-slate-800 rounded-xl p-3 text-xs text-slate-200 focus:outline-none focus:border-amber-500 h-20"
                    />
                  </div>
                </div>
              )}

            </div>

            {/* Modal Footer Actions */}
            <div className="p-6 border-t border-slate-800 bg-slate-950/80 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleSharePlanWhatsapp}
                  className="text-xs font-bold border-green-600/40 text-green-400 hover:bg-green-600/20 rounded-xl gap-2 h-10 cursor-pointer"
                >
                  <MessageSquare className="w-4 h-4 text-green-400 fill-current" />
                  <span>Enviar por WhatsApp</span>
                </Button>
              </div>

              <div className="flex items-center gap-3">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowPlanPartidoModal(null)}
                  className="text-xs font-bold border-slate-800 text-slate-400 hover:bg-slate-800 rounded-xl h-10 cursor-pointer"
                >
                  Cerrar
                </Button>

                <Button
                  type="button"
                  onClick={handleSavePlanPartidoFromModal}
                  className="text-xs font-black uppercase bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl gap-2 cursor-pointer shadow-lg px-5 h-10"
                >
                  <Save className="w-4 h-4" />
                  <span>Guardar Plan de Partido</span>
                </Button>
              </div>
            </div>

          </div>
        </div>
      )}

      {/* Delete Confirmation Modal (custom dialog avoiding browser window.confirm in iframe) */}
      {canDelete && deletingMatch && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/85 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 max-w-md w-full shadow-2xl text-left space-y-4">
            <div className="flex items-center gap-3 text-red-400 border-b border-slate-800 pb-3">
              <div className="w-10 h-10 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5 text-red-400" />
              </div>
              <div>
                <h4 className="font-extrabold text-white text-sm uppercase tracking-wide">
                  Eliminar Partido
                </h4>
                <p className="text-xs text-slate-400">
                  Esta acción eliminará el partido del calendario
                </p>
              </div>
            </div>

            <div className="bg-slate-950/80 border border-slate-850 p-4 rounded-2xl space-y-2 text-xs">
              <p className="text-slate-300 font-medium leading-relaxed">
                ¿Estás seguro de que deseas eliminar el partido contra <strong className="text-white font-bold">{deletingMatch.rival}</strong>?
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-slate-300 font-bold">
                <span className="bg-slate-900 px-2 py-0.5 rounded border border-slate-800">📅 {deletingMatch.fecha || 'Pendiente'}</span>
                <span className="bg-slate-900 px-2 py-0.5 rounded border border-slate-800">⏰ {deletingMatch.hora || 'Por definir'}</span>
                <span className="bg-blue-950/60 text-blue-300 px-2 py-0.5 rounded border border-blue-900 uppercase">{deletingMatch.competicion}</span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setDeletingMatch(null)}
                className="text-xs font-bold border-slate-800 text-slate-400 hover:bg-slate-800 rounded-xl h-10 px-4 cursor-pointer"
              >
                Cancelar
              </Button>
              <Button
                type="button"
                onClick={confirmDeleteMatch}
                className="text-xs font-black uppercase bg-red-600 hover:bg-red-500 text-white rounded-xl h-10 px-5 shadow-lg shadow-red-950/40 gap-2 cursor-pointer transition-all"
              >
                <Trash2 className="w-4 h-4" />
                <span>Eliminar Definitivamente</span>
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Modern Match Live Statistics Modal */}
      {showStatsTrackerModal && (
        <MatchStatsModal
          isOpen={!!showStatsTrackerModal}
          match={showStatsTrackerModal}
          teamName={selectedTeam}
          allPlayers={players}
          onClose={() => setShowStatsTrackerModal(null)}
          onSaveMatch={handleSaveStatsTracker}
        />
      )}

      {/* Official FIFA Matchday Announcement Poster Modal */}
      {showMatchdayPosterModal && (
        <MatchdayPosterModal
          isOpen={!!showMatchdayPosterModal}
          onClose={() => setShowMatchdayPosterModal(null)}
          currentMatch={showMatchdayPosterModal}
          allMatches={matches}
          teamName={selectedTeam}
          players={players}
        />
      )}

      {/* Post-Match Feedback Debrief Modal */}
      {showFeedbackModalMatch && (
        <MatchPostFeedbackModal
          isOpen={!!showFeedbackModalMatch}
          onClose={() => setShowFeedbackModalMatch(null)}
          match={showFeedbackModalMatch}
          teamName={selectedTeam}
          playersList={players}
          onSaveFeedback={handleSavePostMatchFeedback}
        />
      )}

      {/* Rival Crests Manager Modal */}
      <RivalCrestsManagerModal
        isOpen={showRivalCrestsModal}
        onClose={() => setShowRivalCrestsModal(false)}
        initialRivalName={crestModalTargetRival}
        existingRivalNames={Array.from(new Set(matches.map(m => m.rival).filter(Boolean)))}
      />

      {/* Official RFFM 2ª Infantil Grupo 50 Standings Modal */}
      <GroupStandingsModal
        isOpen={showStandingsModal}
        onClose={() => setShowStandingsModal(false)}
        selectedTeam={selectedTeam}
      />

      {/* Sanction & Disciplinary Management Modal */}
      {sanctionModalPlayer && (() => {
        const pStats = playerLeagueStatsMap[sanctionModalPlayer.id] || {
          amarillas: 0,
          rojas: 0,
          minutosLiga: 0,
          convocatorias: 0,
          titularidades: 0,
          suplencias: 0,
          estaSancionado: false,
          partidosSancion: 0,
          motivoSancion: '',
          esApercibido: false
        };

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-150">
            <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-lg p-5 shadow-2xl space-y-4">
              {/* Header */}
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400">
                    <Gavel className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-black text-white uppercase tracking-tight">
                      Gestión Disciplinaria & Sanciones
                    </h3>
                    <p className="text-xs text-slate-400">
                      #{sanctionModalPlayer.dorsal || '•'} {sanctionModalPlayer.nombre} {sanctionModalPlayer.apellidos} ({sanctionModalPlayer.posicion || 'Jugador'})
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSanctionModalPlayer(null)}
                  className="w-7 h-7 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center text-xs font-bold cursor-pointer"
                >
                  ✕
                </button>
              </div>

              {/* Current status overview */}
              <div className="bg-slate-950/70 p-3 rounded-2xl border border-slate-800 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400 font-medium">Estado federativo actual:</span>
                  {pStats.estaSancionado ? (
                    <span className="bg-red-500/20 text-red-300 border border-red-500/40 px-2 py-0.5 rounded font-black text-[11px] flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3 text-red-400" />
                      Sancionado ({pStats.partidosSancion} part.)
                    </span>
                  ) : pStats.esApercibido ? (
                    <span className="bg-amber-500/20 text-amber-300 border border-amber-500/40 px-2 py-0.5 rounded font-black text-[11px] flex items-center gap-1">
                      <AlertCircle className="w-3 h-3 text-amber-400" />
                      Apercibido (4 🟨)
                    </span>
                  ) : (
                    <span className="bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 px-2 py-0.5 rounded font-bold text-[11px] flex items-center gap-1">
                      <Check className="w-3 h-3 text-emerald-400" />
                      Disponible
                    </span>
                  )}
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>Registro acumulado en Liga:</span>
                  <span className="font-mono text-slate-200">
                    {pStats.minutosLiga}' jugados • {pStats.convocatorias} conv. ({pStats.titularidades} tit. / {pStats.suplencias} supl.)
                  </span>
                </div>
              </div>

              {/* Form Controls */}
              <div className="space-y-3.5 text-xs">
                {/* Partidos de sanción */}
                <div>
                  <label className="block text-[11px] font-black text-slate-300 uppercase mb-1">
                    Partidos de sanción pendientes
                  </label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {[0, 1, 2, 3].map(num => (
                      <button
                        key={`num-part-${num}`}
                        type="button"
                        onClick={() => setSanctionModalPartidos(num)}
                        className={`py-2 rounded-xl font-black text-xs transition-all cursor-pointer ${
                          sanctionModalPartidos === num
                            ? (num === 0 ? 'bg-emerald-600 text-white shadow-md' : 'bg-red-600 text-white shadow-md')
                            : 'bg-slate-950 border border-slate-800 text-slate-400 hover:text-white'
                        }`}
                      >
                        {num === 0 ? '0 (Disponible)' : `${num} ${num === 1 ? 'partido' : 'partidos'}`}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Motivo de la sanción */}
                {sanctionModalPartidos > 0 && (
                  <div>
                    <label className="block text-[11px] font-black text-slate-300 uppercase mb-1">
                      Motivo / Origen de la sanción
                    </label>
                    <select
                      value={sanctionModalMotivo}
                      onChange={(e) => setSanctionModalMotivo(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-400 mb-1.5"
                    >
                      <option value="Acumulación de 5 tarjetas amarillas (Ciclo RFFM)">Acumulación de 5 tarjetas amarillas (Ciclo RFFM)</option>
                      <option value="Expulsión directa por tarjeta roja (1 partido)">Expulsión directa por tarjeta roja (1 partido)</option>
                      <option value="Sanción disciplinaria Comité de Competición RFFM (2 partidos)">Sanción disciplinaria Comité de Competición RFFM (2 partidos)</option>
                      <option value="Sanción disciplinaria interna de Club / Descanso">Sanción disciplinaria interna de Club / Descanso</option>
                      <option value="Sanción por doble amonestación arbitral">Sanción por doble amonestación arbitral</option>
                    </select>
                    <input
                      type="text"
                      placeholder="O especifica un motivo personalizado..."
                      value={sanctionModalMotivo}
                      onChange={(e) => setSanctionModalMotivo(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs text-slate-300 focus:outline-none focus:border-amber-400"
                    />
                  </div>
                )}

                {/* Tarjetas Amarillas */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-black text-slate-300 uppercase">
                      Tarjetas amarillas acumuladas en Liga
                    </label>
                    <span className="text-[10px] text-amber-400 font-bold">
                      {sanctionModalAmarillas === 4 ? '⚠️ Al borde de suspensión (4)' : (sanctionModalAmarillas >= 5 ? '🚫 Ciclo cumplido' : '')}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={0}
                      max={20}
                      value={sanctionModalAmarillas}
                      onChange={(e) => {
                        const val = parseInt(e.target.value) || 0;
                        setSanctionModalAmarillas(val);
                        if (val > 0 && val % 5 === 0 && sanctionModalPartidos === 0) {
                          setSanctionModalPartidos(1);
                          setSanctionModalMotivo(`Acumulación de ${val} tarjetas amarillas (Ciclo RFFM)`);
                        }
                      }}
                      className="w-24 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm font-black text-amber-300 focus:outline-none focus:border-amber-400 text-center"
                    />
                    <span className="text-xs text-slate-400">
                      tarjetas amarillas en la presente temporada.
                    </span>
                  </div>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-between pt-2 border-t border-slate-800">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setSanctionModalPartidos(0);
                    setSanctionModalAmarillas(0);
                    handleSaveSanction(sanctionModalPlayer.id, 0, 'Indulto / Libre de sanción', 0);
                  }}
                  className="border-slate-800 text-slate-400 hover:text-white text-xs h-9 px-3 rounded-xl cursor-pointer"
                >
                  Limpiar / Poner a 0
                </Button>

                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setSanctionModalPlayer(null)}
                    className="border-slate-800 text-slate-400 hover:text-white text-xs h-9 px-3 rounded-xl cursor-pointer"
                  >
                    Cancelar
                  </Button>
                  <Button
                    type="button"
                    onClick={() => handleSaveSanction(sanctionModalPlayer.id, sanctionModalPartidos, sanctionModalMotivo, sanctionModalAmarillas)}
                    className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs uppercase h-9 px-4 rounded-xl cursor-pointer shadow-lg shadow-amber-950/40"
                  >
                    Guardar Cambios
                  </Button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Modal for managing team competition & URLs */}
      <TeamCompetitionManagerModal
        isOpen={showCompModal}
        onClose={() => setShowCompModal(false)}
        initialTeamName={selectedTeam}
      />
    </div>
  );
}
