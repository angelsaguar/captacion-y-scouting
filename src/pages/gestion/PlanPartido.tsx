import React, { useState, useEffect, useMemo } from 'react';
import { CLUB_TEAMS } from '@/types';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useAuthStore } from '@/store/useAuthStore';
import { canDeleteRecords, DENY_DELETE_TOOLTIP } from '@/lib/permissions';
import {
  deleteMatchPlanFromFirestore,
  ensurePreSyncMatchSafetyBackup,
  fetchMatchPlansFromFirestore,
  findPlansNeedingCloudSync,
  getDeletedPlanIdsForTeam,
  isFirebaseAuthReady,
  mergeMatchPlanRecords,
  sanitizeFirestoreId,
  subscribeToMatchPlansFromFirestore,
  upsertMatchPlansToFirestore
} from '@/lib/firestoreMatches';
import { 
  Presentation, 
  Plus, 
  Trash2, 
  Calendar, 
  Target, 
  ShieldCheck, 
  Users, 
  Award,
  Sparkles,
  ClipboardList,
  Printer,
  FileText,
  UserCheck,
  Zap,
  Volume2,
  MessageCircle,
  Shield,
  Globe,
  ExternalLink,
  Settings
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { createPortal } from 'react-dom';
import { generateLocalTacticalAdvice, getTacticalAdvice } from '@/lib/tacticalAdvisor';
import RivalBadge from '@/components/partidos/RivalBadge';
import RivalCrestsManagerModal from '@/components/partidos/RivalCrestsManagerModal';
import { RIVAL_TEAMS } from '@/data/rivalStatsData';
import {
  getTeamCompetitionConfig,
  getTeamRivals,
  hydrateCompetitionMatchesFromIndexedDb,
  isInfantilGrupo50Team,
  readScopedTechnicalReport,
  COMPETITION_UPDATED_EVENT,
} from '@/lib/teamCompetitions';
import { ensureTeamCompetitionMatchesLoaded } from '@/lib/rffmPlayerStatsStore';
import TeamCompetitionManagerModal from '@/components/competitions/TeamCompetitionManagerModal';
import { 
  getPlayerActaStats, 
  getRivalActaStats, 
  ACTAS_DATA_UPDATED, 
  getTeamActasData 
} from '@/lib/actasArbitrales';

interface Match {
  id: string;
  rival: string;
  fecha: string;
  estado: string;
}

interface TeamPlayer {
  id: string;
  nombre: string;
  apellidos: string;
  apodo?: string;
  dorsal: string;
  posicion: string;
}

interface MatchPlan {
  id: string;
  matchId: string;
  rivalName: string;
  fechaPartido: string;
  sistema: string;
  sistemaRival: string;
  convocatoria: string[]; // IDs of convoked players
  objetivos_tacticos: string;
  alineacion_propuesta: string;
  puntos_fuertes_rival: string;
  balon_parado: string;
  fecha_creacion: string;
}

export default function PlanPartido() {
  const { user } = useAuthStore();
  const canDelete = canDeleteRecords(user);
  const [selectedTeam, setSelectedTeam] = useState<string>(CLUB_TEAMS[0]);
  const isFemaleTeam = selectedTeam.trim().toUpperCase() === 'SENIOR FEMENINO' || selectedTeam.toUpperCase().includes('FEMENIN');
  const playerNoun = isFemaleTeam ? 'jugadora' : 'jugador';
  const playerNounPlural = isFemaleTeam ? 'jugadoras' : 'jugadores';
  const playerNounUpper = isFemaleTeam ? 'JUGADORA' : 'JUGADOR';
  const playerNounPluralUpper = isFemaleTeam ? 'JUGADORAS' : 'JUGADORES';
  const convocadoNoun = isFemaleTeam ? 'convocada' : 'convocado';
  const convocadosNoun = isFemaleTeam ? 'convocadas' : 'convocados';
  const convocadoNounUpper = isFemaleTeam ? 'CONVOCADA' : 'CONVOCADO';
  const convocadosNounUpper = isFemaleTeam ? 'CONVOCADAS' : 'CONVOCADOS';
  const [matches, setMatches] = useState<Match[]>([]);
  const [roster, setRoster] = useState<TeamPlayer[]>([]);
  const [plans, setPlans] = useState<MatchPlan[]>([]);
  const [activePlan, setActivePlan] = useState<MatchPlan | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingPlanId, setEditingPlanId] = useState<string | null>(null);

  // Print & WhatsApp states
  const [printMode, setPrintMode] = useState<'full' | 'convocatoria' | null>(null);
  const [showWhatsappConvModal, setShowWhatsappConvModal] = useState(false);
  const [whatsappConvMessage, setWhatsappConvMessage] = useState('');

  // Rival crests manager modal
  const [showRivalManager, setShowRivalManager] = useState(false);
  const [selectedRivalForManager, setSelectedRivalForManager] = useState<string | undefined>(undefined);

  // Competition & URLs manager modal
  const [showCompModal, setShowCompModal] = useState(false);
  const [compVersion, setCompVersion] = useState(0);

  useEffect(() => {
    const handleCompUpdated = () => setCompVersion(v => v + 1);
    window.addEventListener(COMPETITION_UPDATED_EVENT, handleCompUpdated);
    return () => window.removeEventListener(COMPETITION_UPDATED_EVENT, handleCompUpdated);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void hydrateCompetitionMatchesFromIndexedDb()
      .then(() => {
        if (cancelled) return false;
        return ensureTeamCompetitionMatchesLoaded(selectedTeam);
      })
      .catch(() => false);
    return () => {
      cancelled = true;
    };
  }, [selectedTeam]);

  const currentConfig = useMemo(() => getTeamCompetitionConfig(selectedTeam), [selectedTeam, compVersion]);
  const currentRivals = useMemo(() => getTeamRivals(selectedTeam), [selectedTeam, compVersion]);

  const [actasVersion, setActasVersion] = useState(0);

  useEffect(() => {
    const handleActasUpdated = () => setActasVersion(v => v + 1);
    window.addEventListener(ACTAS_DATA_UPDATED, handleActasUpdated);
    return () => window.removeEventListener(ACTAS_DATA_UPDATED, handleActasUpdated);
  }, []);

  useEffect(() => {
    const handleAfterPrint = () => {
      setPrintMode(null);
    };
    window.addEventListener('afterprint', handleAfterPrint);
    return () => {
      window.removeEventListener('afterprint', handleAfterPrint);
    };
  }, []);

  // Form state
  const [formData, setFormData] = useState({
    rivalName: '',
    fechaPartido: new Date().toISOString().split('T')[0],
    sistema: '1-4-3-3',
    sistemaRival: '1-4-4-2',
    convocatoria: [] as string[],
    objetivos_tacticos: '',
    alineacion_propuesta: '',
    puntos_fuertes_rival: '',
    balon_parado: ''
  });
  const [isCustomRival, setIsCustomRival] = useState<boolean>(false);

  const rivalActaData = useMemo(() => {
    if (!formData.rivalName) return null;
    return getRivalActaStats(selectedTeam, formData.rivalName);
  }, [selectedTeam, formData.rivalName, actasVersion]);

  const activePlanRivalActa = useMemo(() => {
    if (!activePlan?.rivalName) return null;
    return getRivalActaStats(selectedTeam, activePlan.rivalName);
  }, [selectedTeam, activePlan?.rivalName, actasVersion]);

  // Load team matches, roster & game plans
  useEffect(() => {
    ensurePreSyncMatchSafetyBackup();

    const matchesKey = `team_matches_${selectedTeam}`;
    const savedMatches = localStorage.getItem(matchesKey);
    const scheduledList: Match[] = savedMatches ? JSON.parse(savedMatches) : [];
    setMatches(scheduledList);

    const rosterKey = `team_roster_${selectedTeam}`;
    const savedRoster = localStorage.getItem(rosterKey);
    const playersList: TeamPlayer[] = savedRoster ? JSON.parse(savedRoster) : [];
    setRoster(playersList);

    const fetchPlans = async () => {
      const plansKey = `team_gameplans_${selectedTeam}`;
      const deletedPlanIds = getDeletedPlanIdsForTeam(selectedTeam);
      const savedPlansStr = localStorage.getItem(plansKey);
      const localPlans: MatchPlan[] = savedPlansStr
        ? (() => {
            try {
              return JSON.parse(savedPlansStr);
            } catch {
              return [];
            }
          })()
        : [];

      let cloudPlans: MatchPlan[] = [];
      if (isFirebaseAuthReady()) {
        try {
          const fetchedCloud = await fetchMatchPlansFromFirestore(selectedTeam);
          if (Array.isArray(fetchedCloud)) {
            cloudPlans = fetchedCloud;
          }
        } catch (err) {
          console.warn('Exception fetching match plans from Firestore:', err);
        }
      }

      let dbPlans: MatchPlan[] = [];
      try {
        const { data, error } = await supabase
          .from('match_plans')
          .select('*')
          .eq('team', selectedTeam)
          .order('fecha_partido', { ascending: false });

        if (!error && Array.isArray(data) && data.length > 0) {
          dbPlans = data.map(item => ({
            id: item.id,
            matchId: '',
            rivalName: item.rival_name,
            fechaPartido: item.fecha_partido,
            sistema: item.sistema,
            sistemaRival: item.sistema_rival,
            convocatoria: item.convocatoria || [],
            objetivos_tacticos: item.objetivos_tacticos || '',
            alineacion_propuesta: item.alineacion_propuesta || '',
            puntos_fuertes_rival: item.puntos_fuertes_rival || '',
            balon_parado: item.balon_parado || '',
            fecha_creacion: item.created_at ? item.created_at.split('T')[0] : new Date().toISOString().split('T')[0]
          }));
        }
      } catch (err) {
        console.warn('Exception fetching match plans from local table:', err);
      }

      const mergedPlans: MatchPlan[] = mergeMatchPlanRecords(
        cloudPlans,
        mergeMatchPlanRecords(localPlans, dbPlans, deletedPlanIds),
        deletedPlanIds
      );

      if (mergedPlans.length > 0 || savedPlansStr !== null) {
        setPlans(mergedPlans);
        setActivePlan(prev => {
          if (prev) {
            const found = mergedPlans.find(p => p.id === prev.id);
            if (found) return found;
          }
          return mergedPlans[0] || null;
        });
        localStorage.setItem(plansKey, JSON.stringify(mergedPlans));

        if (isFirebaseAuthReady()) {
          const toBackfill = findPlansNeedingCloudSync(mergedPlans, cloudPlans);
          if (toBackfill.length > 0) {
            upsertMatchPlansToFirestore(toBackfill, selectedTeam).catch(() => {});
          }
        }
      } else {
        setPlans([]);
        setActivePlan(null);
      }
    };

    fetchPlans();

    const unsubLivePlans = subscribeToMatchPlansFromFirestore(selectedTeam, (liveCloudPlans) => {
      const plansKey = `team_gameplans_${selectedTeam}`;
      const deletedPlanIds = getDeletedPlanIdsForTeam(selectedTeam);
      let currentLocal: MatchPlan[] = [];
      try {
        const raw = localStorage.getItem(plansKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) currentLocal = parsed;
        }
      } catch {}

      const mergedLive: MatchPlan[] = mergeMatchPlanRecords(liveCloudPlans, currentLocal, deletedPlanIds);
      setPlans(mergedLive);
      setActivePlan(prev => {
        if (prev) {
          const found = mergedLive.find(p => p.id === prev.id);
          if (found) return found;
        }
        return mergedLive[0] || null;
      });
      try {
        localStorage.setItem(plansKey, JSON.stringify(mergedLive));
      } catch {}
    });

    const handleGlobalPlansUpdated = () => {
      fetchPlans();
    };
    window.addEventListener('lapoveda_plans_updated', handleGlobalPlansUpdated);
    window.addEventListener('lapoveda_firebase_auth_ready', handleGlobalPlansUpdated);

    return () => {
      unsubLivePlans();
      window.removeEventListener('lapoveda_plans_updated', handleGlobalPlansUpdated);
      window.removeEventListener('lapoveda_firebase_auth_ready', handleGlobalPlansUpdated);
    };
  }, [selectedTeam]);

  const savePlans = async (updated: MatchPlan[]) => {
    const normalized = updated.map(p => ({
      ...p,
      id: sanitizeFirestoreId(p.id),
    }));
    setPlans(normalized);
    localStorage.setItem(`team_gameplans_${selectedTeam}`, JSON.stringify(normalized));

    try {
      for (const p of normalized) {
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p.id);
        const payload = {
          team: selectedTeam,
          rival_name: p.rivalName,
          fecha_partido: p.fechaPartido,
          sistema: p.sistema,
          sistema_rival: p.sistemaRival,
          convocatoria: p.convocatoria || [],
          objetivos_tacticos: p.objetivos_tacticos || '',
          alineacion_propuesta: p.alineacion_propuesta || '',
          puntos_fuertes_rival: p.puntos_fuertes_rival || '',
          balon_parado: p.balon_parado || ''
        };

        if (!isSupabaseConfigured || isUuid) {
          await supabase
            .from('match_plans')
            .upsert({ id: p.id, ...payload }, { onConflict: 'id' });
        } else {
          const { data, error } = await supabase
            .from('match_plans')
            .insert({ ...payload })
            .select();

          if (!error && data && data[0]) {
            p.id = data[0].id;
            setPlans([...normalized]);
            localStorage.setItem(`team_gameplans_${selectedTeam}`, JSON.stringify(normalized));
            if (activePlan && activePlan.id === p.id) {
              setActivePlan({ ...activePlan, id: data[0].id });
            }
          }
        }
      }
    } catch (err) {
      console.warn('Failed to sync match plans to table store:', err);
    }

    if (isFirebaseAuthReady()) {
      await upsertMatchPlansToFirestore(normalized, selectedTeam);
    }
  };

  // Generate Counter Strategy with AI
  const handleGenerateAiCounterStrategy = async () => {
    if (!formData.sistemaRival) {
      toast.error('Selecciona el sistema de juego del equipo rival para analizar la contra-estrategia.');
      return;
    }

    const toastId = toast.loading('Analizando el sistema rival con IA Gemini y generando contra-estrategia...');

    try {
      const data = await getTacticalAdvice({
        teamName: selectedTeam,
        rivalName: formData.rivalName || 'Rival',
        rivalSystem: formData.sistemaRival,
        myRoster: roster
      });

      let alineacion = data.instruccionesPorPuesto || '';
      if (!alineacion && roster.length > 0) {
        const gks = roster.filter(p => p.posicion === 'PORTERO');
        const dfs = roster.filter(p => p.posicion === 'DEFENSA');
        const mfs = roster.filter(p => p.posicion === 'CENTROCAMPISTA');
        const fws = roster.filter(p => p.posicion === 'DELANTERO');
        alineacion = `Portería: ${gks[0]?.nombre || 'Titular'}\nDefensa: ${dfs.map(d => d.nombre).slice(0, 4).join(', ') || 'Titulares'}\nMediocampo: ${mfs.map(m => m.nombre).slice(0, 3).join(', ') || 'Titulares'}\nDelantera: ${fws.map(f => f.nombre).slice(0, 3).join(', ') || 'Titulares'}`;
      }

      setFormData(prev => ({
        ...prev,
        sistema: data.sistemaRecomendado || prev.sistema,
        objetivos_tacticos: Array.isArray(data.objetivosTacticos) 
          ? data.objetivosTacticos.join('\n') 
          : (data.objetivosTacticos || data.razonamientoSistema),
        puntos_fuertes_rival: (data.razonamientoSistema ? `Análisis táctico: ${data.razonamientoSistema}\n\n` : '') + 
          (Array.isArray(data.puntosFuertesRival) ? data.puntosFuertesRival.join('\n') : (data.puntosFuertesRival || '')),
        alineacion_propuesta: alineacion,
        balon_parado: data.estrategiaBalonParado || 'Córners ofensivos y faltas con centros tensos.'
      }));

      toast.success('¡Estrategia y sistema de juego aconsejado por la IA cargado con éxito!', { id: toastId });
    } catch (err: any) {
      console.warn('Fallback tactical advice applied:', err);
      const fallback = generateLocalTacticalAdvice(formData.sistemaRival, formData.rivalName, roster, selectedTeam);
      setFormData(prev => ({
        ...prev,
        sistema: fallback.sistemaRecomendado,
        objetivos_tacticos: fallback.objetivosTacticos.join('\n'),
        puntos_fuertes_rival: `Análisis táctico: ${fallback.razonamientoSistema}\n\n` + fallback.puntosFuertesRival.join('\n'),
        alineacion_propuesta: fallback.instruccionesPorPuesto,
        balon_parado: fallback.estrategiaBalonParado
      }));
      toast.success('¡Estrategia táctica recomendada cargada!', { id: toastId });
    }
  };

  const handleSelectRffmRival = (rivalId: string) => {
    const rival =
      currentRivals.find(r => r.id === rivalId) ||
      (isInfantilGrupo50Team(selectedTeam) ? RIVAL_TEAMS.find(r => r.id === rivalId) : undefined);
    if (!rival) return;

    // Check if a prepared technical report exists in scoped localStorage for this team & competition
    const reportData = readScopedTechnicalReport(
      selectedTeam,
      currentConfig?.competicionId,
      currentConfig?.grupoId,
      rival.id
    );

    setFormData(prev => ({
      ...prev,
      rivalName: rival.shortName,
      sistemaRival: reportData?.sistemaRival || prev.sistemaRival,
      sistema: reportData?.sistemaPropio || prev.sistema,
      objetivos_tacticos: reportData?.objetivosOfensivos 
        ? `${reportData.objetivosOfensivos}\n\n${reportData.objetivosDefensivos || ''}`
        : prev.objetivos_tacticos,
      puntos_fuertes_rival: reportData?.puntosFuertesRival || prev.puntos_fuertes_rival,
      balon_parado: reportData?.balonParado || prev.balon_parado,
      alineacion_propuesta: reportData?.alineacionPrevista || prev.alineacion_propuesta
    }));

    toast.success(`Datos del rival ${rival.shortName} cargados desde Estadísticas RFFM.`);
  };

  const handleCreatePlan = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.rivalName.trim()) {
      toast.error('Debe ingresar el nombre del equipo rival.');
      return;
    }

    const newPlan: MatchPlan = {
      id: crypto.randomUUID(),
      matchId: '',
      rivalName: formData.rivalName,
      fechaPartido: formData.fechaPartido,
      sistema: formData.sistema,
      sistemaRival: formData.sistemaRival,
      convocatoria: formData.convocatoria,
      objetivos_tacticos: formData.objetivos_tacticos,
      alineacion_propuesta: formData.alineacion_propuesta,
      puntos_fuertes_rival: formData.puntos_fuertes_rival,
      balon_parado: formData.balon_parado,
      fecha_creacion: new Date().toISOString().split('T')[0]
    };

    const updated = [newPlan, ...plans];
    savePlans(updated);
    setActivePlan(newPlan);
    setShowAddForm(false);
    toast.success(`Plan de partido contra ${formData.rivalName} preparado con éxito.`);

    // Clear form
    setIsCustomRival(false);
    setFormData({
      rivalName: '',
      fechaPartido: new Date().toISOString().split('T')[0],
      sistema: '1-4-3-3',
      sistemaRival: '1-4-4-2',
      convocatoria: [],
      objetivos_tacticos: '',
      alineacion_propuesta: '',
      puntos_fuertes_rival: '',
      balon_parado: ''
    });
  };

  const handleUpdatePlan = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPlanId) return;
    if (!formData.rivalName.trim()) {
      toast.error('El nombre del equipo rival es obligatorio.');
      return;
    }

    const updatedPlans = plans.map(p => {
      if (p.id === editingPlanId) {
        return {
          ...p,
          rivalName: formData.rivalName,
          fechaPartido: formData.fechaPartido,
          sistema: formData.sistema,
          sistemaRival: formData.sistemaRival,
          convocatoria: formData.convocatoria,
          objetivos_tacticos: formData.objetivos_tacticos,
          alineacion_propuesta: formData.alineacion_propuesta,
          puntos_fuertes_rival: formData.puntos_fuertes_rival,
          balon_parado: formData.balon_parado,
        };
      }
      return p;
    });

    savePlans(updatedPlans);
    const updatedActive = updatedPlans.find(p => p.id === editingPlanId) || null;
    setActivePlan(updatedActive);
    setEditingPlanId(null);
    setShowAddForm(false);
    toast.success('Plan de partido modificado con éxito.');

    // Clear form
    setIsCustomRival(false);
    setFormData({
      rivalName: '',
      fechaPartido: new Date().toISOString().split('T')[0],
      sistema: '1-4-3-3',
      sistemaRival: '1-4-4-2',
      convocatoria: [],
      objetivos_tacticos: '',
      alineacion_propuesta: '',
      puntos_fuertes_rival: '',
      balon_parado: ''
    });
  };

  const handleDeletePlan = async (id: string, rival: string) => {
    if (!canDelete) {
      toast.error(DENY_DELETE_TOOLTIP);
      return;
    }
    if (confirm(`¿Estás seguro de dar de baja el plan técnico contra ${rival}?`)) {
      const updated = plans.filter(p => p.id !== id && sanitizeFirestoreId(p.id) !== sanitizeFirestoreId(id));

      // Synchronize deletion via soft-delete tombstone ("marca de baja") without physically deleting historical records
      try {
        await deleteMatchPlanFromFirestore(id, selectedTeam);
      } catch (err) {
        console.warn('Failed to mark match plan as deleted in Firestore:', err);
      }

      await savePlans(updated);
      if (activePlan?.id === id) {
        setActivePlan(updated.length > 0 ? updated[0] : null);
      }
      toast.success('Plan de partido dado de baja (histórico conservado).');
    }
  };

  const togglePlayerInConvocation = (playerId: string) => {
    const player = roster.find(p => p.id === playerId);
    const pStats = player ? getPlayerActaStats(selectedTeam, player) : null;
    const isSelected = formData.convocatoria.includes(playerId);

    if (!isSelected && pStats?.estaSancionado) {
      toast.warning(`⚠️ ATENCIÓN: ${player?.nombre} está sancionado (${pStats.partidosSancion} part. por ${pStats.motivoSancion}). Riesgo de alineación indebida.`, {
        duration: 5000
      });
    }

    setFormData(prev => {
      const updated = isSelected 
        ? prev.convocatoria.filter(id => id !== playerId)
        : [...prev.convocatoria, playerId];
      return { ...prev, convocatoria: updated };
    });
  };

  const handlePrintFull = () => {
    setPrintMode('full');
    setTimeout(() => {
      window.focus();
      window.print();
    }, 150);
  };

  const handlePrintConvocatoriaOnly = () => {
    setPrintMode('convocatoria');
    setTimeout(() => {
      window.focus();
      window.print();
    }, 150);
  };

  const handleOpenWhatsappConvocatoria = () => {
    if (!activePlan) return;
    
    // Build initial list of players
    const listText = activePlan.convocatoria && activePlan.convocatoria.length > 0
      ? activePlan.convocatoria
          .map((id, index) => {
            const pl = roster.find(p => p.id === id);
            const displayName = (pl.apodo && pl.apodo.trim()) ? pl.apodo.trim() : pl.nombre;
            return `🔹 ${pl.dorsal ? `#${pl.dorsal} ` : `${isFemaleTeam ? 'Jugadora' : 'Jugador'} ${index + 1}`}: ${displayName}`;
          })
          .filter(Boolean)
          .join('\n')
      : `No se han seleccionado ${playerNounPlural} ${convocadosNoun}.`;

    const initialMsg = `📢 *FUNDACION. AFE - CONVOCATORIA OFICIAL* 📢\n\n` +
      `⚔️ *Rival:* VS ${activePlan.rivalName}\n` +
      `📅 *Fecha:* ${activePlan.fechaPartido}\n` +
      `👕 *1ª Equipación Oficial:* Camiseta Blanca • Pantalón Verde • Medias Verdes\n\n` +
      `📋 *${isFemaleTeam ? 'Jugadoras Convocadas' : 'Jugadores Convocados'}:* \n${listText}\n\n` +
      `👔 *Cuerpo Técnico FUNDACION. AFE* • Acudir con la equipación oficial 1 hora antes del encuentro. ¡Vamos equipo! 💪🟢⚪`;

    setWhatsappConvMessage(initialMsg);
    setShowWhatsappConvModal(true);
  };

  return (
    <div className="space-y-6">
      {/* Selector & Actions */}
      <div className="flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between bg-slate-900/60 border border-slate-900 p-4 rounded-2xl print:hidden">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 w-full sm:w-auto">
          <div className="w-full sm:w-auto flex flex-col gap-1.5">
            <label className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Equipo Activo</label>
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

          <div className="pt-1 sm:pt-4">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-bold px-2.5 py-1 rounded-xl bg-cyan-950/50 border border-cyan-800/40 text-cyan-300">
                🏆 {currentConfig.categoryName} ({currentConfig.temporada})
              </span>
              {currentConfig.urlClasificacion && (
                <a
                  href={currentConfig.urlClasificacion}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] text-cyan-400 hover:text-cyan-300 font-bold flex items-center gap-1 hover:underline"
                  title="Abrir enlace oficial de clasificación y resultados"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>Web RFFM</span>
                </a>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <Button 
            type="button"
            variant="outline"
            onClick={() => setShowCompModal(true)}
            className="w-full sm:w-auto text-xs font-bold uppercase tracking-wider border-slate-800 bg-slate-950/80 hover:bg-slate-800 text-cyan-300 flex items-center justify-center gap-2 rounded-xl"
            title="Configurar URLs de resultados, temporadas y rivales para este equipo"
          >
            <Globe className="w-4 h-4 text-cyan-400" />
            <span>Calendario & Rivales RFFM</span>
          </Button>

          <Button 
            type="button"
            variant="outline"
            onClick={() => {
              setSelectedRivalForManager(activePlan?.rivalName || formData.rivalName || undefined);
              setShowRivalManager(true);
            }}
            className="w-full sm:w-auto text-xs font-bold uppercase tracking-wider border-slate-800 bg-slate-950/80 hover:bg-slate-800 text-slate-200 flex items-center justify-center gap-2 rounded-xl"
          >
            <Shield className="w-4 h-4 text-amber-400" />
            <span>Escudos Rivales</span>
          </Button>

          <Button 
            onClick={() => {
              if (!showAddForm) {
                setEditingPlanId(null);
                setIsCustomRival(false);
                setFormData({
                  rivalName: '',
                  fechaPartido: new Date().toISOString().split('T')[0],
                  sistema: '1-4-3-3',
                  sistemaRival: '1-4-4-2',
                  convocatoria: [],
                  objetivos_tacticos: '',
                  alineacion_propuesta: '',
                  puntos_fuertes_rival: '',
                  balon_parado: ''
                });
              }
              setShowAddForm(!showAddForm);
            }}
            className="w-full sm:w-auto text-xs font-bold uppercase tracking-wider bg-orange-600 hover:bg-orange-500 flex items-center justify-center gap-2 rounded-xl shadow-md"
          >
            <Plus className="w-4 h-4" />
            <span>Elaborar Plan de Partido</span>
          </Button>
        </div>
      </div>

      {/* Add Plan Form */}
      {showAddForm && (
        <form onSubmit={editingPlanId ? handleUpdatePlan : handleCreatePlan} className="bg-slate-900/40 border border-slate-900 p-6 rounded-2xl space-y-6 animate-in slide-in-from-top duration-200 print:hidden">
          <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-4 border-b border-slate-800 pb-4">
            <h4 className="text-sm font-extrabold uppercase text-white tracking-wide flex items-center gap-2">
              <Presentation className="w-4 h-4 text-orange-500" />
              <span>{editingPlanId ? 'Modificar Plan Técnico & Convocatoria' : 'Nuevo Plan Técnico & Convocatoria'}</span>
            </h4>
            <Button
              type="button"
              onClick={handleGenerateAiCounterStrategy}
              className="text-xs font-bold bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-400 hover:to-orange-500 text-white flex items-center gap-1.5 self-start sm:self-auto shadow-md"
            >
              <Sparkles className="w-4 h-4 text-white animate-pulse" />
              <span>Propuesta Táctica IA ✨</span>
            </Button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-bold text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-indigo-400" />
                  <span>Equipo Rival * ({currentConfig.categoryName})</span>
                </label>
                {formData.rivalName.trim() && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedRivalForManager(formData.rivalName);
                      setShowRivalManager(true);
                    }}
                    className="text-[10px] text-amber-400 hover:text-amber-300 font-extrabold uppercase hover:underline cursor-pointer"
                  >
                    Escudo
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                {formData.rivalName.trim() && (
                  <RivalBadge 
                    rivalName={formData.rivalName} 
                    size="sm" 
                    onUploadClick={() => {
                      setSelectedRivalForManager(formData.rivalName);
                      setShowRivalManager(true);
                    }}
                  />
                )}
                
                <div className="relative flex-1">
                  <select
                    value={
                      isCustomRival
                        ? 'custom'
                        : (currentRivals.find(r => 
                            !r.isMyTeam && (
                              r.shortName.toLowerCase() === formData.rivalName.toLowerCase() ||
                              r.name.toLowerCase() === formData.rivalName.toLowerCase() ||
                              r.id === formData.rivalName
                            )
                          )?.id || (formData.rivalName ? 'custom' : ''))
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) {
                        setIsCustomRival(false);
                        setFormData(prev => ({ ...prev, rivalName: '' }));
                      } else if (val === 'custom') {
                        setIsCustomRival(true);
                        setFormData(prev => ({ ...prev, rivalName: '' }));
                      } else {
                        setIsCustomRival(false);
                        handleSelectRffmRival(val);
                      }
                    }}
                    required={!isCustomRival}
                    className="w-full bg-slate-950 border border-slate-800 hover:border-slate-700 focus:border-indigo-500 rounded-xl p-2.5 text-xs text-white focus:outline-none transition-all font-bold cursor-pointer"
                  >
                    <option value="" disabled>-- Selecciona un rival de {selectedTeam} --</option>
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
                </div>
              </div>

              {isCustomRival && (
                <div className="mt-2 animate-in fade-in duration-150 bg-slate-950/80 p-2.5 rounded-xl border border-amber-500/40 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[10px] text-amber-300 font-bold uppercase tracking-wider">
                      Nombre de rival personalizado
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setIsCustomRival(false);
                        const firstRival = currentRivals.find(r => !r.isMyTeam);
                        if (firstRival) handleSelectRffmRival(firstRival.id);
                      }}
                      className="text-[10px] text-blue-400 hover:underline font-bold"
                    >
                      Volver a lista del grupo
                    </button>
                  </div>
                  <input
                    type="text"
                    required
                    autoFocus
                    placeholder="Ej. Real Madrid Infantil B, Amistoso..."
                    value={formData.rivalName}
                    onChange={(e) => setFormData({ ...formData, rivalName: e.target.value })}
                    className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-xs text-white focus:outline-none focus:border-amber-400 font-bold placeholder:text-slate-500"
                  />
                  <p className="text-[9.5px] text-slate-400">
                    Partidos amistosos o no federados en {currentConfig.categoryName}.
                  </p>
                </div>
              )}
            </div>

            <div>
              <label className="text-xs font-bold text-slate-400 uppercase tracking-wider block">Fecha del Partido *</label>
              <input
                type="date"
                required
                value={formData.fechaPartido}
                onChange={(e) => setFormData({...formData, fechaPartido: e.target.value})}
                className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-2.5 mt-1 text-xs text-white focus:outline-none focus:border-blue-500 transition-all font-bold cursor-pointer"
              />
            </div>

            <div>
              <label className="text-xs font-bold text-slate-400 uppercase tracking-wider block">Nuestro Sistema</label>
              <select 
                value={formData.sistema}
                onChange={(e) => setFormData({...formData, sistema: e.target.value})}
                className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1 cursor-pointer font-bold"
              >
                <option value="1-4-3-3">1-4-3-3</option>
                <option value="1-4-4-2">1-4-4-2</option>
                <option value="1-4-4-2 (en rombo)">1-4-4-2 (en rombo)</option>
                <option value="1-4-2-3-1">1-4-2-3-1</option>
                <option value="1-3-2-3-2">1-3-2-3-2</option>
                <option value="1-3-4-3">1-3-4-3</option>
                <option value="1-3-5-2">1-3-5-2</option>
                <option value="1-5-3-2">1-5-3-2</option>
              </select>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-400 uppercase tracking-wider block">Sistema del Rival</label>
              <select 
                value={formData.sistemaRival}
                onChange={(e) => setFormData({...formData, sistemaRival: e.target.value})}
                className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1 cursor-pointer font-bold"
              >
                <option value="1-4-3-3">1-4-3-3</option>
                <option value="1-4-4-2">1-4-4-2</option>
                <option value="1-4-4-2 (en rombo)">1-4-4-2 (en rombo)</option>
                <option value="1-4-2-3-1">1-4-2-3-1</option>
                <option value="1-3-2-3-2">1-3-2-3-2</option>
                <option value="1-3-4-3">1-3-4-3</option>
                <option value="1-3-5-2">1-3-5-2</option>
                <option value="1-5-3-2">1-5-3-2</option>
              </select>
            </div>

            {/* Convocation Builder Selector */}
            <div className="col-span-full bg-slate-950 p-4 rounded-xl border border-slate-850 space-y-3">
              <span className="text-xs font-bold text-slate-300 uppercase tracking-widest flex items-center gap-1.5">
                <UserCheck className="w-4 h-4 text-emerald-500" />
                <span>Construir Convocatoria ({formData.convocatoria.length} {isFemaleTeam ? 'Jugadoras Seleccionadas' : 'Jugadores Seleccionados'})</span>
              </span>
              <p className="text-[10px] text-slate-500">Haz clic sobre {isFemaleTeam ? 'las jugadoras' : 'los jugadores'} del equipo para {isFemaleTeam ? 'convocarlas' : 'convocarlos'} al encuentro.</p>
              
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2.5 pt-1">
                {roster.map(p => {
                  const isSelected = formData.convocatoria.includes(p.id);
                  const pStats = getPlayerActaStats(selectedTeam, p);
                  const amarillas = pStats?.amarillas ?? 0;
                  const goles = pStats?.goles ?? 0;
                  const minutos = pStats?.minutos ?? 0;
                  const estaSancionado = pStats?.estaSancionado ?? false;
                  const esApercibido = pStats?.esApercibido ?? false;

                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => togglePlayerInConvocation(p.id)}
                      className={`p-2.5 rounded-xl text-[11px] text-left border transition-all flex flex-col justify-between font-bold cursor-pointer ${
                        isSelected 
                          ? 'bg-emerald-500/15 border-emerald-500 text-white shadow-sm ring-1 ring-emerald-500/50' 
                          : estaSancionado
                            ? 'bg-red-950/20 border-red-900/50 hover:border-red-700 text-slate-300'
                            : 'bg-slate-900 border-slate-850 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between w-full">
                        <span className="truncate font-black text-xs text-white">
                          {p.dorsal ? `#${p.dorsal} ` : ''}{(p.apodo && p.apodo.trim()) ? p.apodo.trim() : p.nombre}
                        </span>
                        <span className="text-[8px] opacity-70 uppercase font-mono px-1 rounded bg-slate-800 text-slate-300">{p.posicion.substring(0,3)}</span>
                      </div>

                      {/* Disciplinary & Acta Stats Row */}
                      <div className="flex items-center gap-1.5 flex-wrap mt-1.5 pt-1 border-t border-slate-800/80 text-[9px]">
                        {estaSancionado ? (
                          <span className="bg-red-500/30 text-red-300 px-1 py-0.2 rounded font-black text-[8px] animate-pulse">
                            ⛔ SANCIONADO ({pStats?.partidosSancion || 1}p)
                          </span>
                        ) : esApercibido ? (
                          <span className="bg-amber-500/20 text-amber-300 px-1 py-0.2 rounded font-black text-[8px]">
                            ⚠️ APERCIBIDO (4🟨)
                          </span>
                        ) : (
                          <span className={`px-1 py-0.2 rounded font-black text-[8px] ${amarillas > 0 ? 'bg-yellow-500/15 text-yellow-300' : 'bg-slate-800/60 text-slate-400'}`}>
                            🟨 {amarillas}
                          </span>
                        )}

                        {goles > 0 && (
                          <span className="bg-emerald-500/20 text-emerald-300 px-1 py-0.2 rounded font-black text-[8px]">
                            ⚽ {goles}
                          </span>
                        )}

                        {minutos > 0 && (
                          <span className="bg-blue-500/15 text-blue-300 px-1 py-0.2 rounded font-bold text-[8px]">
                            ⏱️ {minutos}'
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
                {roster.length === 0 && (
                  <div className="col-span-full py-4 text-center text-slate-650 text-xs font-semibold">
                    No hay {playerNounPlural} {isFemaleTeam ? 'cargadas' : 'cargados'} en la plantilla.
                  </div>
                )}
              </div>
            </div>

            {/* Rival Acta Intelligence Box */}
            {rivalActaData && (
              <div className="col-span-full bg-slate-950 border border-amber-500/30 rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-amber-400 animate-pulse"></span>
                    <span className="text-xs font-black text-amber-300 uppercase tracking-wider">
                      ⚖️ Informe de Actas Arbitrales RFFM: {rivalActaData.shortName}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const note = `[ACTAS RFFM ${rivalActaData.shortName}]: ${rivalActaData.amarillas} 🟨 amarillas, ${rivalActaData.rojas} 🟥 rojas acumuladas. Goleadores: ${rivalActaData.goleadores.map(g => `${g.nombre} (${g.minuto}')`).join(', ') || 'Sin goles'}. Amonestados: ${rivalActaData.jugadoresAmonestados.map(a => `${a.nombre} (J${a.jornada})`).join(', ') || 'Ninguno'}.`;
                      setFormData(prev => ({
                        ...prev,
                        puntos_fuertes_rival: prev.puntos_fuertes_rival ? `${prev.puntos_fuertes_rival}\n\n${note}` : note
                      }));
                      toast.success('Datos de actas volcados a los puntos clave del rival.');
                    }}
                    className="text-[10px] font-black text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 px-2.5 py-1 rounded-lg transition-colors cursor-pointer"
                  >
                    ⚡ Volcar al Informe Táctico
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div className="bg-slate-900/80 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-[9px] text-slate-500 block uppercase font-bold">Tarjetas Amarillas</span>
                    <span className="text-sm font-black text-amber-400">🟨 {rivalActaData.amarillas}</span>
                  </div>
                  <div className="bg-slate-900/80 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-[9px] text-slate-500 block uppercase font-bold">Expulsiones / Rojas</span>
                    <span className="text-sm font-black text-rose-400">🟥 {rivalActaData.rojas}</span>
                  </div>
                  <div className="bg-slate-900/80 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-[9px] text-slate-500 block uppercase font-bold">Goles en Actas</span>
                    <span className="text-sm font-black text-emerald-400">⚽ {rivalActaData.golesFavor} GF / {rivalActaData.golesContra} GC</span>
                  </div>
                  <div className="bg-slate-900/80 p-2.5 rounded-xl border border-slate-800">
                    <span className="text-[9px] text-slate-500 block uppercase font-bold">Partidos en Actas</span>
                    <span className="text-sm font-black text-white">{rivalActaData.partidosJugados} PJ</span>
                  </div>
                </div>

                {rivalActaData.goleadores.length > 0 && (
                  <div className="text-[10px] text-slate-300 bg-slate-900/60 p-2 rounded-xl border border-slate-800">
                    <strong className="text-emerald-400 font-bold block mb-0.5">🎯 Goleadores identificados en actas:</strong>
                    <span>{rivalActaData.goleadores.map(g => `${g.nombre} (${g.minuto}')`).join(' • ')}</span>
                  </div>
                )}

                {rivalActaData.jugadoresAmonestados.length > 0 && (
                  <div className="text-[10px] text-slate-300 bg-slate-900/60 p-2 rounded-xl border border-slate-800">
                    <strong className="text-amber-400 font-bold block mb-0.5">⚠️ Jugadores amonestados en actas:</strong>
                    <span>{rivalActaData.jugadoresAmonestados.map(a => `${a.nombre} (J${a.jornada}, ${a.minuto}')`).join(' • ')}</span>
                  </div>
                )}
              </div>
            )}

            <div className="col-span-full grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="text-xs font-semibold text-slate-400">Objetivos Tácticos Principales</label>
                <textarea 
                  value={formData.objetivos_tacticos}
                  onChange={(e) => setFormData({...formData, objetivos_tacticos: e.target.value})}
                  className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1 h-32 leading-relaxed"
                  placeholder="Ej. Bloque medio defensivo rápido..."
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-400">Alineación Teórica Recomendada</label>
                <textarea 
                  value={formData.alineacion_propuesta}
                  onChange={(e) => setFormData({...formData, alineacion_propuesta: e.target.value})}
                  className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1 h-32 leading-relaxed"
                  placeholder="Enumera el once inicial titular..."
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-400">Puntos Fuertes / Debilidades del Rival</label>
                <textarea 
                  value={formData.puntos_fuertes_rival}
                  onChange={(e) => setFormData({...formData, puntos_fuertes_rival: e.target.value})}
                  className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1 h-32 leading-relaxed"
                  placeholder="Describe cómo neutralizar las fortalezas del oponente..."
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-400">Estrategia a Balón Parado (ABP)</label>
                <textarea 
                  value={formData.balon_parado}
                  onChange={(e) => setFormData({...formData, balon_parado: e.target.value})}
                  className="w-full bg-slate-950 border border-slate-850 hover:border-slate-800 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-blue-500 transition-all mt-1 h-32 leading-relaxed"
                  placeholder="Detalla saques de esquina, faltas y marcas..."
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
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
              className="text-xs bg-orange-600 hover:bg-orange-500 text-white font-bold"
            >
              {editingPlanId ? 'Guardar Cambios' : 'Crear Plan Matchday'}
            </Button>
          </div>
        </form>
      )}

      {/* Main Grid: Feed & Plan Book */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 print:block">
        
        {/* Left column: Scheduled Game plans lists */}
        <div className="lg:col-span-1 bg-slate-900/30 border border-slate-900 rounded-3xl p-4 space-y-4 print:hidden">
          <div className="flex items-center justify-between">
            <h5 className="font-bold text-xs text-slate-400 uppercase tracking-widest">Planes de Partido</h5>
            <span className="text-[10px] bg-slate-950 border border-slate-850 text-slate-400 px-2.5 py-1 rounded-full font-bold">{plans.length}</span>
          </div>

          <div className="space-y-2 max-h-[500px] overflow-y-auto pr-1">
            {plans.length > 0 ? (
              plans.map((pl) => {
                const isActive = activePlan?.id === pl.id;
                
                return (
                  <div 
                    key={pl.id}
                    onClick={() => setActivePlan(pl)}
                    className={`p-3.5 rounded-2xl border transition-all cursor-pointer flex flex-col justify-between gap-2 group relative ${
                      isActive 
                        ? 'bg-blue-600/10 border-blue-600' 
                        : 'bg-slate-950/40 border-slate-850 hover:border-slate-800'
                    }`}
                  >
                    <div>
                      <div className="flex gap-1 mb-1.5">
                        <span className="text-[9px] text-orange-400 font-extrabold bg-orange-500/10 border border-orange-500/15 px-2 py-0.5 rounded uppercase">
                          {pl.sistema}
                        </span>
                        <span className="text-[9px] text-blue-400 font-extrabold bg-blue-500/10 border border-blue-500/15 px-2 py-0.5 rounded uppercase">
                          VS {pl.sistemaRival}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 mt-1">
                        <RivalBadge rivalName={pl.rivalName} size="xs" className="shrink-0" />
                        <h6 className="font-bold text-white text-xs truncate max-w-[170px]">VS {pl.rivalName}</h6>
                      </div>
                      <p className="text-[10px] text-slate-500 font-bold mt-1">Fecha partido: {pl.fechaPartido}</p>
                    </div>

                    {/* Delete button (Admin only) */}
                    {canDelete && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeletePlan(pl.id, pl.rivalName);
                        }}
                        className="absolute right-3.5 top-3.5 text-slate-500 hover:text-red-400 p-1 opacity-0 group-hover:opacity-100 transition-opacity"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })
            ) : (
              <div className="py-12 text-center text-slate-500 border border-dashed border-slate-850 rounded-2xl flex flex-col items-center justify-center gap-1.5">
                <Presentation className="w-8 h-8 text-slate-700" />
                <h6 className="font-bold text-slate-400 text-xs uppercase">No hay dossieres creados</h6>
                <p className="text-[9px] text-slate-650 max-w-xs">Diseña tu primer dossier táctico para el próximo partido.</p>
              </div>
            )}
          </div>
        </div>

        {/* Right column: Game Plan Dossier book details */}
        <div className="lg:col-span-2 bg-slate-900/30 border border-slate-900 rounded-3xl p-6 flex flex-col justify-between gap-6 min-h-[500px] print:hidden">
          {activePlan ? (
            <div className="space-y-6">
              
              {/* Dossier Header details */}
              <div className="border-b border-slate-900 pb-5 space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <RivalBadge 
                      rivalName={activePlan.rivalName} 
                      size="lg" 
                      className="shrink-0"
                      onUploadClick={() => {
                        setSelectedRivalForManager(activePlan.rivalName);
                        setShowRivalManager(true);
                      }}
                    />
                    <div>
                      <h4 className="font-extrabold text-white text-base uppercase tracking-tight flex items-center gap-2">
                        <span className="w-2.5 h-6 bg-orange-500 rounded-sm inline-block shrink-0" />
                        <span>DOSSIER TÁCTICO: VS {activePlan.rivalName}</span>
                      </h4>
                      <p className="text-[11px] text-slate-400 font-bold uppercase mt-1">
                        FECHA ENCUENTRO: {activePlan.fechaPartido} • SISTEMA: {activePlan.sistema} (FUNDACION. AFE) VS {activePlan.sistemaRival} (RIVAL)
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2 items-center">
                  <Button 
                    onClick={() => {
                      setEditingPlanId(activePlan.id);
                      const isGroupRival = RIVAL_TEAMS.some(r => 
                        !r.isMyTeam && (
                          r.shortName.toLowerCase() === activePlan.rivalName.toLowerCase() ||
                          r.name.toLowerCase() === activePlan.rivalName.toLowerCase() ||
                          r.id === activePlan.rivalName
                        )
                      );
                      setIsCustomRival(!isGroupRival);
                      setFormData({
                        rivalName: activePlan.rivalName,
                        fechaPartido: activePlan.fechaPartido,
                        sistema: activePlan.sistema,
                        sistemaRival: activePlan.sistemaRival,
                        convocatoria: activePlan.convocatoria || [],
                        objetivos_tacticos: activePlan.objetivos_tacticos || '',
                        alineacion_propuesta: activePlan.alineacion_propuesta || '',
                        puntos_fuertes_rival: activePlan.puntos_fuertes_rival || '',
                        balon_parado: activePlan.balon_parado || '',
                      });
                      setShowAddForm(true);
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    variant="outline" 
                    className="text-xs font-bold uppercase border-slate-800 hover:bg-slate-800 rounded-xl px-4 py-1.5 h-auto cursor-pointer flex items-center gap-1.5"
                  >
                    <FileText className="w-4 h-4 text-blue-500" />
                    <span>Modificar Plan</span>
                  </Button>

                  <Button 
                    onClick={handlePrintFull}
                    variant="outline" 
                    className="text-xs font-bold uppercase border-slate-800 hover:bg-slate-800 rounded-xl px-4 py-1.5 h-auto cursor-pointer flex items-center gap-1.5 text-orange-500"
                  >
                    <Printer className="w-4 h-4" />
                    <span>Dossier Completo</span>
                  </Button>

                  <Button 
                    onClick={handlePrintConvocatoriaOnly}
                    className="text-xs font-bold uppercase bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl px-4 py-1.5 h-auto cursor-pointer flex items-center gap-1.5"
                  >
                    <Printer className="w-4 h-4" />
                    <span>Imprimir Convocatoria</span>
                  </Button>

                  <Button 
                    onClick={handleOpenWhatsappConvocatoria}
                    className="text-xs font-bold uppercase bg-blue-600 hover:bg-blue-500 text-white rounded-xl px-4 py-1.5 h-auto cursor-pointer flex items-center gap-1.5"
                  >
                    <MessageCircle className="w-4 h-4" />
                    <span>WhatsApp Convocatoria</span>
                  </Button>
                </div>
              </div>

              {/* Convocatoria list */}
              <div className="bg-slate-950/60 border border-slate-850 rounded-2xl p-4 space-y-2.5 print:bg-gray-100 print:border-gray-300 print:text-black">
                <h5 className="font-extrabold text-white text-[10px] uppercase tracking-wider flex items-center gap-1.5 text-emerald-400 border-b border-slate-900 pb-2 print:text-black print:border-gray-300">
                  <UserCheck className="w-4 h-4 text-emerald-500 print:text-black" />
                  <span>Convocatoria de {playerNounPlural} ({activePlan.convocatoria?.length || 0})</span>
                </h5>
                {activePlan.convocatoria && activePlan.convocatoria.length > 0 ? (
                  <div className="flex flex-wrap gap-2 text-xs font-mono font-bold">
                    {activePlan.convocatoria.map(id => {
                      const pl = roster.find(p => p.id === id);
                      if (!pl) return null;
                      return (
                        <span key={id} className="bg-slate-900/80 border border-slate-800 text-slate-300 px-3 py-1 rounded-lg uppercase print:bg-white print:border-gray-300 print:text-black">
                          {pl.dorsal ? `#${pl.dorsal} ` : ''}{pl.nombre} {pl.apellidos.substring(0, 8)}
                        </span>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500 italic">No se ha registrado una convocatoria oficial para este encuentro.</p>
                )}
              </div>

              {/* Dossier structured grids */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs leading-relaxed print:block print:space-y-4">
                
                {/* Block 1: Objetivos tacticos */}
                <div className="bg-slate-950/60 border border-slate-850 rounded-2xl p-4 space-y-2.5 print:bg-transparent print:border-none print:p-0 print:text-black">
                  <h5 className="font-extrabold text-white text-[10px] uppercase tracking-wider flex items-center gap-1.5 text-orange-400 border-b border-slate-900 pb-2 print:text-black print:border-b print:border-gray-400 print:text-xs">
                    <Target className="w-4 h-4 text-orange-500 print:hidden" />
                    <span>Objetivos Tácticos de Bloque & Contra-Estrategia IA</span>
                  </h5>
                  <p className="text-slate-300 font-medium whitespace-pre-wrap print:text-black">{activePlan.objetivos_tacticos || 'Sin objetivos de bloque especificados.'}</p>
                </div>

                {/* Block 2: Alineacion propuesta */}
                <div className="bg-slate-950/60 border border-slate-850 rounded-2xl p-4 space-y-2.5 print:bg-transparent print:border-none print:p-0 print:text-black">
                  <h5 className="font-extrabold text-white text-[10px] uppercase tracking-wider flex items-center gap-1.5 text-blue-400 border-b border-slate-900 pb-2 print:text-black print:border-b print:border-gray-400 print:text-xs">
                    <Users className="w-4 h-4 text-blue-500 print:hidden" />
                    <span>Alineación Teórica Propuesta</span>
                  </h5>
                  <p className="text-slate-300 font-mono whitespace-pre-wrap leading-relaxed print:text-black">{activePlan.alineacion_propuesta || 'Sin alineación redactada.'}</p>
                </div>

                {/* Block 3: Analisis Rival */}
                <div className="bg-slate-950/60 border border-slate-850 rounded-2xl p-4 space-y-2.5 print:bg-transparent print:border-none print:p-0 print:text-black">
                  <h5 className="font-extrabold text-white text-[10px] uppercase tracking-wider flex items-center gap-1.5 text-red-400 border-b border-slate-900 pb-2 print:text-black print:border-b print:border-gray-400 print:text-xs">
                    <Award className="w-4 h-4 text-red-500 print:hidden" />
                    <span>Puntos Fuertes / Vigilancias Rival</span>
                  </h5>
                  <p className="text-slate-300 font-medium whitespace-pre-wrap print:text-black">{activePlan.puntos_fuertes_rival || 'Sin análisis del rival redactado.'}</p>
                </div>

                {/* Block 4: Balon parado */}
                <div className="bg-slate-950/60 border border-slate-850 rounded-2xl p-4 space-y-2.5 print:bg-transparent print:border-none print:p-0 print:text-black">
                  <h5 className="font-extrabold text-white text-[10px] uppercase tracking-wider flex items-center gap-1.5 text-emerald-400 border-b border-slate-900 pb-2 print:text-black print:border-b print:border-gray-400 print:text-xs">
                    <ShieldCheck className="w-4 h-4 text-emerald-500 print:hidden" />
                    <span>Estrategia a Balón Parado (ABP)</span>
                  </h5>
                  <p className="text-slate-300 font-medium whitespace-pre-wrap print:text-black">{activePlan.balon_parado || 'Sin jugadas de estrategia añadidas.'}</p>
                </div>

              </div>

            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center gap-2">
              <Presentation className="w-12 h-12 text-slate-800" />
              <h5 className="font-bold text-white uppercase text-sm">Sin dossier activo</h5>
              <p className="text-xs text-slate-500 max-w-xs">Crea un nuevo dossier técnico o selecciona uno para preparar tu próxima jornada de competición.</p>
            </div>
          )}
        </div>

      </div>

      {/* WhatsApp Convocatoria Modal */}
      {showWhatsappConvModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-200">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 max-w-xl w-full shadow-2xl text-left space-y-4">
            <div className="flex items-center gap-2 text-blue-400 border-b border-slate-800 pb-3">
              <MessageCircle className="w-5 h-5" />
              <h4 className="font-extrabold text-white text-base uppercase tracking-wider">Enviar Convocatoria por WhatsApp</h4>
            </div>
            
            <p className="text-xs text-slate-400">
              Copia o edita este mensaje listo para enviar al grupo de WhatsApp del equipo o a {isFemaleTeam ? 'las jugadoras' : 'los jugadores'}:
            </p>

            <div className="space-y-1.5">
              <textarea
                value={whatsappConvMessage}
                onChange={(e) => setWhatsappConvMessage(e.target.value)}
                rows={10}
                className="w-full bg-slate-950 border border-slate-800 hover:border-slate-700 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-blue-500 transition-all font-mono leading-relaxed resize-none"
                placeholder="Escribe el mensaje de convocatoria..."
              />
            </div>

            <div className="bg-blue-950/40 border border-blue-900/30 rounded-2xl p-4 space-y-2.5 text-xs text-blue-300">
              <span className="font-bold uppercase tracking-wider block text-[10px] text-blue-400">💡 Instrucciones de envío:</span>
              <p className="leading-relaxed">
                Por seguridad, WhatsApp no permite enviar mensajes automáticamente. Al pulsar cualquiera de los botones, se abrirá WhatsApp con tu mensaje precargado. Solo tendrás que elegir el destinatario o grupo y pulsar **Enviar**.
              </p>
            </div>

            <div className="flex flex-col gap-2 pt-2">
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowWhatsappConvModal(false)}
                  className="flex-1 text-xs font-bold uppercase border-slate-800 text-slate-300 hover:text-white"
                >
                  Cancelar
                </Button>
                
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    navigator.clipboard.writeText(whatsappConvMessage);
                    toast.success('¡Mensaje copiado al portapapeles!');
                  }}
                  className="flex-1 text-xs font-bold uppercase border-slate-800 text-slate-300 hover:text-white"
                >
                  Copiar Mensaje
                </Button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Button
                  type="button"
                  onClick={() => {
                    const url = `https://api.whatsapp.com/send?text=${encodeURIComponent(whatsappConvMessage)}`;
                    window.open(url, '_blank', 'noopener,noreferrer');
                    toast.success('Abriendo WhatsApp App...');
                  }}
                  className="text-xs font-bold uppercase bg-emerald-600 hover:bg-emerald-500 text-white flex items-center justify-center gap-1.5 py-2.5 h-auto"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>WhatsApp (Móvil / App)</span>
                </Button>

                <Button
                  type="button"
                  onClick={() => {
                    const url = `https://web.whatsapp.com/send?text=${encodeURIComponent(whatsappConvMessage)}`;
                    window.open(url, '_blank', 'noopener,noreferrer');
                    toast.success('Abriendo WhatsApp Web...');
                  }}
                  className="text-xs font-bold uppercase bg-teal-600 hover:bg-teal-500 text-white flex items-center justify-center gap-1.5 py-2.5 h-auto"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>WhatsApp Web (Navegador)</span>
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* PRINT-ONLY CONVOCATORIA POR SEPARADO */}
      {activePlan && createPortal(
        <div id="printable-convocatoria" className="print-only-convocatoria-container text-black bg-white min-h-screen">
          <div className="border-4 border-double border-emerald-400 p-12 rounded-3xl relative max-w-2xl mx-auto my-12">
            <div className="border-b-4 border-emerald-600 pb-4 text-center">
              <h1 className="text-3xl font-black tracking-tight text-emerald-700">FUNDACION. AFE</h1>
              <p className="text-sm font-extrabold text-slate-600 uppercase tracking-widest mt-1">CONVOCATORIA OFICIAL MATCHDAY</p>
              <div className="text-[10px] text-emerald-700 font-bold uppercase mt-1">
                1ª EQUIPACIÓN: CAMISETA BLANCA • PANTALÓN VERDE • MEDIAS VERDES
              </div>
            </div>

            <div className="bg-slate-100 p-6 rounded-2xl border border-slate-300 my-6">
              <div className="grid grid-cols-2 gap-4 text-center">
                <div className="border-r border-slate-300 py-1">
                  <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Rival</p>
                  <p className="text-sm font-black text-slate-900">VS {activePlan.rivalName}</p>
                </div>
                <div className="py-1">
                  <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Fecha Partido</p>
                  <p className="text-sm font-black text-slate-900">{activePlan.fechaPartido}</p>
                </div>
              </div>
            </div>

            <div className="space-y-4 my-6">
              <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider border-b-2 border-slate-950 pb-2 flex items-center justify-between">
                <span>{isFemaleTeam ? 'Jugadoras Convocadas' : 'Jugadores Convocados'}</span>
                <span className="bg-slate-900 text-white px-2.5 py-0.5 rounded-full text-xs font-extrabold">Total: {activePlan.convocatoria?.length || 0}</span>
              </h3>

              {activePlan.convocatoria && activePlan.convocatoria.length > 0 ? (
                <div className="grid grid-cols-2 gap-3">
                  {activePlan.convocatoria.map((id, index) => {
                    const pl = roster.find(p => p.id === id);
                    if (!pl) return null;
                    return (
                      <div key={`conv-print-sep-${id}`} className="flex items-center gap-3 bg-slate-50 border border-slate-200 p-3 rounded-xl shadow-sm">
                        <span className="w-8 h-8 bg-emerald-600 text-white rounded-full flex items-center justify-center font-black text-sm shrink-0">
                          {pl.dorsal || index + 1}
                        </span>
                        <div>
                          <p className="font-extrabold text-sm text-slate-900 uppercase leading-none">{(pl.apodo && pl.apodo.trim()) ? pl.apodo.trim() : pl.nombre}</p>
                          <p className="text-[10px] text-slate-500 font-bold uppercase mt-1">{pl.posicion}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-slate-500 italic text-center py-12">No se han seleccionado {playerNounPlural} {convocadosNoun} todavía.</p>
              )}
            </div>

            <div className="pt-12 text-center max-w-md mx-auto">
              <div className="border-t border-slate-350 pt-3">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Cuerpo Técnico • FUNDACION. AFE</p>
                <p className="text-[10px] text-slate-500 mt-1">Por favor, acudan con la equipación oficial (Camiseta Blanca, Pantalón Verde, Medias Verdes) 1 hora antes del encuentro.</p>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* PRINT-ONLY DUPLICATE CONTAINERS TO ENSURE PERFECT PDF DIVISION */}
      {activePlan && createPortal(
        <div id="printable-plan" className="print-only-container text-black bg-white min-h-screen">
          
          {/* PAGE 1: DOSSIER TÁCTICO */}
          <div className="print-page border-4 border-double border-slate-400 p-12 rounded-3xl relative mb-12">
            <div className="border-b-4 border-slate-900 pb-4 text-center">
              <h1 className="text-2xl font-black tracking-tight text-slate-900">FUNDACION. AFE</h1>
              <p className="text-xs font-bold text-slate-500 uppercase">DOSSIER TÁCTICO OFICIAL • {selectedTeam}</p>
            </div>

            <div className="grid grid-cols-2 gap-4 bg-slate-100 p-4 rounded-xl border border-slate-300 my-6">
              <div className="flex items-center gap-3">
                <RivalBadge rivalName={activePlan.rivalName} size="md" className="shrink-0 shadow-sm" />
                <div>
                  <p className="text-[10px] font-bold text-slate-500 uppercase">Rival del Encuentro</p>
                  <p className="text-sm font-extrabold text-slate-900">VS {activePlan.rivalName}</p>
                </div>
              </div>
              <div>
                <p className="text-[10px] font-bold text-slate-500 uppercase">Fecha del Partido</p>
                <p className="text-sm font-extrabold text-slate-900">{activePlan.fechaPartido}</p>
              </div>
              <div>
                <p className="text-[10px] font-bold text-slate-500 uppercase">Sistema Propuesto</p>
                <p className="text-xs font-extrabold text-slate-900">{activePlan.sistema}</p>
              </div>
              <div>
                <p className="text-[10px] font-bold text-slate-500 uppercase">Sistema Rival</p>
                <p className="text-xs font-extrabold text-slate-900">{activePlan.sistemaRival}</p>
              </div>
            </div>

            <div className="space-y-4">
              <div className="border-b-2 border-slate-200 pb-2">
                <h3 className="text-xs font-black uppercase text-slate-900">1. Objetivos Tácticos de Bloque & Contra-Estrategia</h3>
                <p className="text-xs text-slate-850 whitespace-pre-wrap mt-1.5 leading-relaxed">{activePlan.objetivos_tacticos || 'Sin objetivos especificados.'}</p>
              </div>

              <div className="border-b-2 border-slate-200 pb-2">
                <h3 className="text-xs font-black uppercase text-slate-900">2. Alineación Teórica Propuesta</h3>
                <p className="text-xs text-slate-850 whitespace-pre-wrap font-mono mt-1.5 leading-relaxed">{activePlan.alineacion_propuesta || 'Sin alineación propuesta.'}</p>
              </div>

              <div className="border-b-2 border-slate-200 pb-2">
                <h3 className="text-xs font-black uppercase text-slate-900">3. Puntos Fuertes / Vigilancias del Rival</h3>
                <p className="text-xs text-slate-850 whitespace-pre-wrap mt-1.5 leading-relaxed">{activePlan.puntos_fuertes_rival || 'Sin análisis del rival.'}</p>
              </div>

              <div className="border-b-2 border-slate-200 pb-2">
                <h3 className="text-xs font-black uppercase text-slate-900">4. Estrategia a Balón Parado (ABP)</h3>
                <p className="text-xs text-slate-850 whitespace-pre-wrap mt-1.5 leading-relaxed">{activePlan.balon_parado || 'Sin jugadas de estrategia.'}</p>
              </div>
            </div>
            
            <div className="pt-8 text-center text-[10px] text-gray-400 font-bold uppercase tracking-wider">
              <span>FUNDACION. AFE © 2026 • DOSSIER DE COMPETICIÓN</span>
            </div>
          </div>

          {/* PAGE 2: HOJA DE CONVOCATORIA (IMPRESA POR SEPARADO) */}
          <div className="print-page border-4 border-double border-emerald-400 p-12 rounded-3xl relative">
            <div className="border-b-4 border-emerald-600 pb-4 text-center">
              <h1 className="text-3xl font-black tracking-tight text-emerald-700">FUNDACION. AFE</h1>
              <p className="text-sm font-extrabold text-slate-600 uppercase tracking-widest mt-1">CONVOCATORIA OFICIAL MATCHDAY</p>
              <div className="bg-emerald-600/10 border border-emerald-500/20 rounded-lg p-2.5 mt-3 max-w-md mx-auto">
                <p className="text-xs font-extrabold text-emerald-800 uppercase">Jornada de Competición • {selectedTeam}</p>
                <p className="text-[10px] font-bold text-emerald-700 uppercase mt-0.5">Indumentaria: Camiseta Blanca • Pantalón Verde • Medias Verdes</p>
              </div>
            </div>

            <div className="bg-slate-100 p-6 rounded-2xl border border-slate-300 my-6 max-w-2xl mx-auto">
              <div className="grid grid-cols-2 gap-4 text-center items-center">
                <div className="border-r border-slate-300 py-1 flex items-center justify-center gap-3">
                  <RivalBadge rivalName={activePlan.rivalName} size="md" className="shrink-0 shadow-sm" />
                  <div className="text-left">
                    <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Rival</p>
                    <p className="text-base font-black text-slate-900 uppercase mt-0.5">VS {activePlan.rivalName}</p>
                  </div>
                </div>
                <div className="py-1">
                  <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Fecha Encuentro</p>
                  <p className="text-lg font-black text-slate-900 mt-0.5">{activePlan.fechaPartido}</p>
                </div>
              </div>
            </div>

            <div className="max-w-2xl mx-auto space-y-4 my-6">
              <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider border-b-2 border-slate-950 pb-2 flex items-center justify-between">
                <span>{isFemaleTeam ? 'Jugadoras Convocadas' : 'Jugadores Convocados'}</span>
                <span className="bg-slate-900 text-white px-2.5 py-0.5 rounded-full text-xs font-extrabold">Total: {activePlan.convocatoria?.length || 0}</span>
              </h3>

              {activePlan.convocatoria && activePlan.convocatoria.length > 0 ? (
                <div className="grid grid-cols-2 gap-3">
                  {activePlan.convocatoria.map((id, index) => {
                    const pl = roster.find(p => p.id === id);
                    if (!pl) return null;
                    return (
                      <div key={`conv-print-${id}`} className="flex items-center gap-3 bg-slate-50 border border-slate-200 p-3 rounded-xl shadow-sm">
                        <span className="w-8 h-8 bg-emerald-600 text-white rounded-full flex items-center justify-center font-black text-sm shrink-0">
                          {pl.dorsal || index + 1}
                        </span>
                        <div>
                          <p className="font-extrabold text-sm text-slate-900 uppercase leading-none">{(pl.apodo && pl.apodo.trim()) ? pl.apodo.trim() : pl.nombre}</p>
                          <p className="text-[10px] text-slate-500 font-bold uppercase mt-1">{pl.posicion}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-slate-500 italic text-center py-12">No se han seleccionado {playerNounPlural} {convocadosNoun} todavía.</p>
              )}
            </div>

            <div className="pt-12 text-center max-w-md mx-auto">
              <div className="border-t border-slate-350 pt-3">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Cuerpo Técnico • FUNDACION. AFE</p>
                <p className="text-[10px] text-slate-500 mt-1">Por favor, acudan con la equipación oficial (Camiseta Blanca, Pantalón Verde, Medias Verdes) 1 hora antes del encuentro.</p>
              </div>
            </div>
          </div>

        </div>,
        document.body
      )}

      {/* Printable Style Block */}
      <style>{`
        .print-only-container, .print-only-convocatoria-container {
          display: none !important;
        }
        @media print {
          html, body {
            background-color: white !important;
            background: white !important;
            color: black !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          #root {
            display: none !important;
          }
          ${printMode === 'full' ? `
            .print-only-container {
              display: block !important;
              background: white !important;
              color: black !important;
            }
          ` : ''}
          ${printMode === 'convocatoria' ? `
            .print-only-convocatoria-container {
              display: block !important;
              background: white !important;
              color: black !important;
            }
          ` : ''}
          .print-page {
            page-break-after: always;
            break-after: page;
            min-height: 100vh;
          }
          @page {
            size: portrait;
            margin: 15mm;
          }
        }
      `}</style>

      {/* Modal for managing rival team crests */}
      <RivalCrestsManagerModal
        isOpen={showRivalManager}
        onClose={() => {
          setShowRivalManager(false);
          setSelectedRivalForManager(undefined);
        }}
        preselectedRival={selectedRivalForManager}
      />

      {/* Modal for managing team competition & URLs */}
      <TeamCompetitionManagerModal
        isOpen={showCompModal}
        onClose={() => setShowCompModal(false)}
        initialTeamName={selectedTeam}
      />
    </div>
  );
}
