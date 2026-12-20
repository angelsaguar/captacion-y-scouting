import React, { useState, useMemo, useEffect, useRef } from 'react';
import { 
  Trophy, 
  BarChart3, 
  Clock, 
  ShieldAlert, 
  TrendingUp, 
  Users, 
  Swords, 
  Award,
  Layers,
  Flame,
  ShieldCheck,
  RefreshCw,
  ExternalLink,
  ChevronRight,
  Hourglass,
  ArrowLeftRight,
  FileText,
  BrainCircuit,
  LayoutDashboard,
  Globe,
  UserCheck,
  CalendarDays
} from 'lucide-react';
import { CLUB_TEAMS } from '@/types';
import {
  getTeamCompetitionConfig,
  getTeamRivals,
  hasConfiguredCompetition,
  hydrateCompetitionMatchesFromIndexedDb,
  COMPETITION_UPDATED_EVENT,
} from '@/lib/teamCompetitions';
import { ensureTeamCompetitionMatchesLoaded } from '@/lib/rffmPlayerStatsStore';
import { ACTAS_DATA_UPDATED } from '@/lib/actasArbitrales';
import { computeLiveTeamCollectiveStats, syncTeamWithFederationFull } from '@/lib/liveRivalStats';
import TeamCompetitionManagerModal from '@/components/competitions/TeamCompetitionManagerModal';
import { Button } from '@/components/ui/button';
import { RivalAttributionBanner } from '@/components/rivales/RivalAttributionBanner';
import { RivalGeneralTable } from '@/components/rivales/RivalGeneralTable';
import { RivalRankings } from '@/components/rivales/RivalRankings';
import { RivalGoalTimingChart } from '@/components/rivales/RivalGoalTimingChart';
import { RivalSubstitutionsChart } from '@/components/rivales/RivalSubstitutionsChart';
import { RivalIntervalsChart } from '@/components/rivales/RivalIntervalsChart';
import { RivalDisciplineChart } from '@/components/rivales/RivalDisciplineChart';
import { RivalJornadasEvolution } from '@/components/rivales/RivalJornadasEvolution';
import { RivalTeamDossier } from '@/components/rivales/RivalTeamDossier';
import { RivalHeadToHead } from '@/components/rivales/RivalHeadToHead';
import { RivalTechnicalReport } from '@/components/rivales/RivalTechnicalReport';
import { RivalTacticalSimulator } from '@/components/rivales/RivalTacticalSimulator';
import { RivalComprehensiveDashboard } from '@/components/rivales/RivalComprehensiveDashboard';
import { RivalTeamPlayersView } from '@/components/rivales/RivalTeamPlayersView';
import { RivalStatisticalReport } from '@/components/rivales/RivalStatisticalReport';
import { RivalCompetitionCalendar } from '@/components/rivales/RivalCompetitionCalendar';
import { RivalSyncModal } from '@/components/rivales/RivalSyncModal';
import { ActasCoverageAlert } from '@/components/rivales/ActasCoverageAlert';
import { toast } from 'sonner';

type ActiveTab = 
  | 'general'
  | 'calendario'
  | 'dashboard'
  | 'simulador'
  | 'informe'
  | 'informe-estadistico'
  | 'cambios'
  | 'cronometria'
  | 'rankings' 
  | 'franjas' 
  | 'disciplina' 
  | 'evolucion' 
  | 'dossier'
  | 'jugadoras'
  | 'comparador';

export default function EstadisticasRivales() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('general');
  const [selectedClubTeam, setSelectedClubTeam] = useState<string>(CLUB_TEAMS[0]);
  const [showCompModal, setShowCompModal] = useState(false);
  const [compVersion, setCompVersion] = useState(0);

  useEffect(() => {
    const handleCompUpdated = () => {
      setCompVersion(v => v + 1);
      setDataVersion(v => v + 1);
    };
    window.addEventListener(COMPETITION_UPDATED_EVENT, handleCompUpdated);
    window.addEventListener(ACTAS_DATA_UPDATED, handleCompUpdated);
    return () => {
      window.removeEventListener(COMPETITION_UPDATED_EVENT, handleCompUpdated);
      window.removeEventListener(ACTAS_DATA_UPDATED, handleCompUpdated);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void hydrateCompetitionMatchesFromIndexedDb()
      .then(() => {
        if (cancelled) return false;
        return ensureTeamCompetitionMatchesLoaded(selectedClubTeam);
      })
      .catch(() => false);
    return () => {
      cancelled = true;
    };
  }, [selectedClubTeam]);

  const currentConfig = useMemo(() => getTeamCompetitionConfig(selectedClubTeam), [selectedClubTeam, compVersion]);
  const currentRivals = useMemo(() => getTeamRivals(selectedClubTeam), [selectedClubTeam, compVersion]);

  const [selectedTeamId, setSelectedTeamId] = useState<string>(() => {
    const initialRivals = getTeamRivals(CLUB_TEAMS[0]);
    try {
      const stored = sessionStorage.getItem(`rivales_selected_team_${CLUB_TEAMS[0]}`);
      if (stored && initialRivals.some((r) => r.id === stored)) return stored;
    } catch {
      // Ignore storage errors
    }
    return initialRivals.find((r) => r.isMyTeam)?.id || initialRivals[0]?.id || '';
  });
  const [compareTeamA, setCompareTeamA] = useState<string>(() => {
    const initialRivals = getTeamRivals(CLUB_TEAMS[0]);
    return initialRivals.find((r) => r.isMyTeam)?.id || initialRivals[0]?.id || '';
  });
  const [compareTeamB, setCompareTeamB] = useState<string>(() => {
    const initialRivals = getTeamRivals(CLUB_TEAMS[0]);
    return initialRivals.find((r) => !r.isMyTeam)?.id || initialRivals[1]?.id || initialRivals[0]?.id || '';
  });
  const [isSyncModalOpen, setIsSyncModalOpen] = useState(false);
  const [isQuickSyncing, setIsQuickSyncing] = useState(false);
  const [dataVersion, setDataVersion] = useState(0);
  const prevClubTeamRef = useRef<string | null>(null);

  // Persist selectedTeamId per club team so reloads and syncs preserve the active rival team without cross-team leaks
  useEffect(() => {
    if (!selectedTeamId || !currentRivals.some((r) => r.id === selectedTeamId)) return;
    try {
      sessionStorage.setItem(`rivales_selected_team_${selectedClubTeam}`, selectedTeamId);
    } catch {
      // Ignore storage quota errors
    }
  }, [selectedClubTeam, selectedTeamId, currentRivals]);

  // Preserve selected rival team across syncs/updates/reloads; only fall back when club team changes or team disappears
  useEffect(() => {
    const clubChanged = prevClubTeamRef.current !== null && prevClubTeamRef.current !== selectedClubTeam;
    prevClubTeamRef.current = selectedClubTeam;

    const myTeam = currentRivals.find(r => r.isMyTeam);
    const firstRival = currentRivals.find(r => !r.isMyTeam);
    let storedForClub = '';
    try {
      storedForClub = sessionStorage.getItem(`rivales_selected_team_${selectedClubTeam}`) || '';
    } catch {
      storedForClub = '';
    }

    setSelectedTeamId((prev) => {
      if (!clubChanged && prev && currentRivals.some((r) => r.id === prev)) {
        return prev;
      }
      if (storedForClub && currentRivals.some((r) => r.id === storedForClub)) {
        return storedForClub;
      }
      return myTeam?.id || currentRivals[0]?.id || '';
    });

    setCompareTeamA((prev) => {
      if (!clubChanged && prev && currentRivals.some((r) => r.id === prev)) {
        return prev;
      }
      return myTeam?.id || currentRivals[0]?.id || '';
    });

    setCompareTeamB((prev) => {
      if (!clubChanged && prev && currentRivals.some((r) => r.id === prev)) {
        return prev;
      }
      return firstRival?.id || currentRivals[1]?.id || currentRivals[0]?.id || '';
    });
  }, [selectedClubTeam, currentRivals]);

  // Re-compute all stats whenever dataVersion, currentConfig or selectedClubTeam updates
  const stats = useMemo(() => {
    return computeLiveTeamCollectiveStats(selectedClubTeam, currentConfig);
  }, [dataVersion, selectedClubTeam, currentConfig]);

  const totalGfGrupo = useMemo(() => stats.reduce((acc, s) => acc + s.gf, 0), [stats]);
  const totalPjGrupo = useMemo(() => stats.reduce((acc, s) => acc + s.pj, 0) / 2, [stats]);
  const promedioGolesPartido = totalPjGrupo > 0 ? (totalGfGrupo / totalPjGrupo).toFixed(2) : '0';
  const lider = stats[0];
  const ourTeam = stats.find(s => s.team.isMyTeam);

  const handleSelectTeamFromTable = (teamId: string) => {
    setSelectedTeamId(teamId);
    setActiveTab('dossier');
  };

  const handlePrepareReport = (teamId: string) => {
    setSelectedTeamId(teamId);
    setActiveTab('informe');
  };

  const handleOpenSimulator = (teamId: string) => {
    setSelectedTeamId(teamId);
    setActiveTab('simulador');
  };

  const handleOpenDashboard = (teamId: string) => {
    setSelectedTeamId(teamId);
    setActiveTab('dashboard');
  };

  const handleStartComparison = (teamA: string, teamB: string) => {
    setCompareTeamA(teamA);
    setCompareTeamB(teamB);
    setActiveTab('comparador');
  };

  const tabsConfig = [
    { id: 'general', label: 'Tabla Colectiva', icon: Layers },
    { id: 'calendario', label: 'Calendario', icon: CalendarDays },
    { id: 'dashboard', label: 'Dashboard Rival', icon: LayoutDashboard },
    { id: 'simulador', label: 'Simulador Táctico', icon: BrainCircuit },
    { id: 'informe', label: 'Informe Técnico', icon: FileText },
    { id: 'informe-estadistico', label: 'Informe Estadístico', icon: BarChart3 },
    { id: 'cambios', label: 'Sustituciones', icon: ArrowLeftRight },
    { id: 'cronometria', label: 'Cronometría', icon: Hourglass },
    { id: 'rankings', label: 'Rankings Top', icon: Award },
    { id: 'franjas', label: 'Franjas (15\')', icon: Clock },
    { id: 'disciplina', label: 'Disciplina', icon: ShieldAlert },
    { id: 'evolucion', label: 'Evolución', icon: TrendingUp },
    { id: 'dossier', label: 'Ficha 360°', icon: Users },
    { id: 'jugadoras', label: 'Jugadoras', icon: UserCheck },
    { id: 'comparador', label: 'Comparador', icon: Swords },
  ];

  return (
    <div className="max-w-7xl mx-auto space-y-6 p-2 sm:p-4 estadisticas-rivales-root">
      
      {/* 0. Selector de Equipo del Club y Competición Activa */}
      <div className="estadisticas-rivales-print-hide flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between bg-slate-900/80 border border-slate-800 p-4 rounded-2xl shadow-xl">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 w-full sm:w-auto">
          <div className="w-full sm:w-auto flex flex-col gap-1.5">
            <label className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">
              Equipo del Club a Examinar
            </label>
            <select
              value={selectedClubTeam}
              onChange={(e) => setSelectedClubTeam(e.target.value)}
              className="bg-slate-950 text-cyan-300 font-black text-sm border border-cyan-800/40 rounded-xl px-4 py-2 focus:outline-none focus:border-cyan-400 transition-all cursor-pointer"
            >
              {CLUB_TEAMS.map(team => (
                <option key={team} value={team}>{team}</option>
              ))}
            </select>
          </div>

          <div className="pt-1 sm:pt-4">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-bold px-3 py-1 rounded-xl bg-cyan-950/60 border border-cyan-800/40 text-cyan-300">
                🏆 {currentConfig.categoryName} ({currentConfig.temporada})
              </span>
              {currentConfig.urlClasificacion && (
                <a
                  href={currentConfig.urlClasificacion}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] text-cyan-400 hover:text-cyan-300 font-bold flex items-center gap-1 hover:underline"
                  title="Abrir enlace oficial en web de la federación"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Web RFFM ↗</span>
                </a>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <Button
            type="button"
            onClick={() => setShowCompModal(true)}
            className="text-xs font-black uppercase tracking-wider bg-gradient-to-r from-cyan-900/70 to-blue-900/70 hover:from-cyan-800 hover:to-blue-800 border border-cyan-500/40 text-cyan-300 flex items-center gap-2 rounded-xl h-10 px-4 cursor-pointer shadow-md"
            title="Configurar URLs de resultados, temporadas y rivales para este equipo"
          >
            <Globe className="w-4 h-4 text-cyan-400" />
            <span>Calendario & Rivales RFFM</span>
          </Button>
        </div>
      </div>

      {/* 1. Official Attribution & Privacy Banner */}
      <div className="estadisticas-rivales-print-hide">
        <RivalAttributionBanner 
          onOpenSyncModal={() => setIsSyncModalOpen(true)}
          dataVersion={dataVersion}
          selectedClubTeam={selectedClubTeam}
          competitionConfig={currentConfig}
        />
      </div>

      {/* 2. Top Summary KPI Cards */}
      <div className="estadisticas-rivales-print-hide grid grid-cols-2 md:grid-cols-4 gap-4">
        {/* Leader Card */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex items-center gap-3 shadow-lg">
          <div className="w-12 h-12 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400 flex-shrink-0">
            <Trophy className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <span className="text-[10px] uppercase font-bold text-slate-500 block">Líder del Grupo</span>
            <h4 className="text-sm font-black text-white truncate">{lider?.team.shortName || 'Sin datos'}</h4>
            <p className="text-[11px] text-amber-400 font-semibold">
              {lider ? `${lider.puntos} pts • ${lider.gf} GF` : 'Pendiente de sincronizar'}
            </p>
          </div>
        </div>

        {/* Our Team Card */}
        <div className="bg-slate-900 border border-emerald-500/30 rounded-2xl p-4 flex items-center gap-3 shadow-lg">
          <div className="w-12 h-12 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 flex-shrink-0">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <span className="text-[10px] uppercase font-bold text-emerald-400 block">Nuestro Equipo</span>
            <h4 className="text-sm font-black text-white truncate">{ourTeam?.team.shortName || selectedClubTeam}</h4>
            <p className="text-[11px] text-emerald-400 font-semibold truncate">
              {ourTeam
                ? `${ourTeam.pos}º Puesto • ${ourTeam.puntos} pts`
                : hasConfiguredCompetition(currentConfig)
                  ? `${currentConfig.categoryName}${currentRivals.length > 0 ? ` (${currentRivals.length} equipos)` : ''}`
                  : 'Sin competición vinculada'}
            </p>
          </div>
        </div>

        {/* Total Goals Card */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex items-center gap-3 shadow-lg">
          <div className="w-12 h-12 rounded-xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-400 flex-shrink-0">
            <Flame className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <span className="text-[10px] uppercase font-bold text-slate-500 block">Goles Totales Grupo</span>
            <h4 className="text-xl font-black text-white">{totalGfGrupo} Goles</h4>
            <p className="text-[11px] text-slate-400 font-semibold">{promedioGolesPartido} goles/partido</p>
          </div>
        </div>

        {/* Fair play card */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex items-center gap-3 shadow-lg">
          <div className="w-12 h-12 rounded-xl bg-purple-500/10 border border-purple-500/20 flex items-center justify-center text-purple-400 flex-shrink-0">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <span className="text-[10px] uppercase font-bold text-slate-500 block">Equipos Catalogados</span>
            <h4 className="text-xl font-black text-white">{currentRivals.length} Equipos</h4>
            <p className="text-[11px] text-purple-400 font-semibold">100% Colectivo RFFM</p>
          </div>
        </div>
      </div>

      {/* 3. Navigation Sub-Tabs: 100% visible on screen without scroll */}
      <div className="estadisticas-rivales-print-hide bg-slate-900/90 border border-slate-800 p-1.5 rounded-2xl shadow-xl">
        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-8 gap-1.5">
          {tabsConfig.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as ActiveTab)}
                title={tab.label}
                className={`px-2 py-2 sm:py-2.5 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 text-center cursor-pointer ${
                  isActive
                    ? 'bg-blue-600 text-white shadow-lg shadow-blue-900/40 font-black ring-1 ring-blue-400/40'
                    : 'bg-slate-950/80 text-slate-400 hover:text-white hover:bg-slate-800/80 border border-slate-800/80'
                }`}
              >
                <Icon className="w-3.5 h-3.5 flex-shrink-0" />
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 4. Active Tab Content */}
      <div className="space-y-6">
        {stats.length === 0 && activeTab !== 'jugadoras' && activeTab !== 'calendario' ? (
          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-8 text-center space-y-4 shadow-xl">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
              <Globe className="w-7 h-7" />
            </div>
            {hasConfiguredCompetition(currentConfig) ? (
              <>
                <div className="space-y-1.5 max-w-xl mx-auto">
                  <h3 className="text-lg font-black text-white uppercase tracking-tight">
                    {selectedClubTeam} • {currentConfig.categoryName}
                  </h3>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Competición vinculada (Competición {currentConfig.competicionId} / Grupo {currentConfig.grupoId} • {currentConfig.matchDurationMinutes || 90} min). Pulsa sincronizar para descargar los equipos, clasificación y actas oficiales de la RFFM.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                  <Button
                    type="button"
                    disabled={isQuickSyncing}
                    onClick={async () => {
                      setIsQuickSyncing(true);
                      const toastId = toast.loading(`Sincronizando ${selectedClubTeam} con RFFM...`);
                      try {
                        const res = await syncTeamWithFederationFull(selectedClubTeam);
                        setCompVersion((v) => v + 1);
                        setDataVersion((v) => v + 1);
                        toast.success(
                          `Sincronizado: ${res.config.categoryName} (${res.config.rivals.length} equipos).`,
                          { id: toastId }
                        );
                      } catch (err: any) {
                        toast.error(err?.message || 'Error al sincronizar con RFFM.', { id: toastId });
                      } finally {
                        setIsQuickSyncing(false);
                      }
                    }}
                    className="text-xs font-black uppercase tracking-wider bg-blue-600 hover:bg-blue-500 text-white px-5 py-2.5 rounded-xl cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-4 h-4 mr-1.5 ${isQuickSyncing ? 'animate-spin' : ''}`} />
                    <span>{isQuickSyncing ? 'Sincronizando RFFM...' : `Sincronizar Equipos de ${selectedClubTeam}`}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setShowCompModal(true)}
                    className="text-xs font-bold border-slate-700 text-slate-300 hover:text-white px-4 py-2.5 rounded-xl cursor-pointer"
                  >
                    <Globe className="w-4 h-4 mr-1.5" />
                    <span>Gestionar URL RFFM</span>
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="space-y-1.5 max-w-xl mx-auto">
                  <h3 className="text-lg font-black text-white uppercase tracking-tight">
                    {selectedClubTeam} sin competición RFFM vinculada
                  </h3>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Cada equipo del club mantiene su propia competición independiente. Vincula la URL oficial del calendario RFFM de <strong>{selectedClubTeam}</strong> para cargar su clasificación, rivales, jornadas, actas y duración reglamentaria ({currentConfig.matchDurationMinutes || 90} min).
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                  <Button
                    type="button"
                    onClick={() => setShowCompModal(true)}
                    className="text-xs font-black uppercase tracking-wider bg-blue-600 hover:bg-blue-500 text-white px-5 py-2.5 rounded-xl cursor-pointer"
                  >
                    <Globe className="w-4 h-4 mr-1.5" />
                    <span>Vincular Calendario RFFM de {selectedClubTeam}</span>
                  </Button>
                </div>
              </>
            )}
          </div>
        ) : (
          <>
            {activeTab !== 'jugadoras' && activeTab !== 'informe-estadistico' && activeTab !== 'calendario' && (
              <div className="estadisticas-rivales-print-hide">
                <ActasCoverageAlert
                  selectedClubTeam={selectedClubTeam}
                  competitionConfig={currentConfig}
                  onDataUpdated={() => setDataVersion(v => v + 1)}
                  contextHint={
                    activeTab === 'cambios'
                      ? 'substitutions'
                      : activeTab === 'franjas' || activeTab === 'cronometria'
                      ? 'goals'
                      : activeTab === 'disciplina'
                      ? 'discipline'
                      : 'general'
                  }
                />
              </div>
            )}

            {activeTab === 'general' && (
              <RivalGeneralTable
                stats={stats}
                onSelectTeam={handleSelectTeamFromTable}
                selectedTeamId={selectedTeamId}
                selectedClubTeam={selectedClubTeam}
                competitionConfig={currentConfig}
                onDataUpdated={() => setDataVersion(v => v + 1)}
              />
            )}

            {activeTab === 'calendario' && (
              <RivalCompetitionCalendar
                selectedClubTeam={selectedClubTeam}
                competitionConfig={currentConfig}
                onOpenCompetitionManager={() => setShowCompModal(true)}
              />
            )}

            {activeTab === 'dashboard' && (
              <RivalComprehensiveDashboard
                stats={stats}
                initialTeamId={selectedTeamId}
                selectedClubTeam={selectedClubTeam}
                competitionConfig={currentConfig}
                onSelectTeamId={(id) => setSelectedTeamId(id)}
                onOpenSimulator={handleOpenSimulator}
                onOpenReport={handlePrepareReport}
                onOpenDossier={handleSelectTeamFromTable}
              />
            )}

            {activeTab === 'simulador' && (
              <RivalTacticalSimulator
                stats={stats}
                initialTeamId={selectedTeamId}
                selectedClubTeam={selectedClubTeam}
                competitionConfig={currentConfig}
                onSelectTeamId={(id) => setSelectedTeamId(id)}
                onOpenReport={handlePrepareReport}
                onOpenDashboard={handleOpenDashboard}
              />
            )}

            {activeTab === 'rankings' && (
              <RivalRankings
                stats={stats}
                selectedClubTeam={selectedClubTeam}
                competitionConfig={currentConfig}
                onSelectTeam={handleSelectTeamFromTable}
              />
            )}

            {activeTab === 'informe' && (
              <RivalTechnicalReport
                stats={stats}
                initialTeamId={selectedTeamId}
                selectedClubTeam={selectedClubTeam}
                competitionConfig={currentConfig}
                onSelectTeamId={(id) => setSelectedTeamId(id)}
                onSelectTeamDossier={handleSelectTeamFromTable}
                onOpenSimulator={handleOpenSimulator}
              />
            )}

            {activeTab === 'cambios' && (
              <RivalSubstitutionsChart
                stats={stats}
                selectedClubTeam={selectedClubTeam}
                competitionConfig={currentConfig}
                onSelectTeam={handleSelectTeamFromTable}
              />
            )}

            {activeTab === 'cronometria' && (
              <RivalGoalTimingChart
                stats={stats}
                selectedClubTeam={selectedClubTeam}
                competitionConfig={currentConfig}
                onSelectTeam={handleSelectTeamFromTable}
              />
            )}

            {activeTab === 'franjas' && (
              <RivalIntervalsChart
                stats={stats}
                selectedTeamId={selectedTeamId}
                selectedClubTeam={selectedClubTeam}
                competitionConfig={currentConfig}
                onSelectTeam={(id) => setSelectedTeamId(id)}
              />
            )}

            {activeTab === 'disciplina' && (
              <RivalDisciplineChart
                stats={stats}
                selectedClubTeam={selectedClubTeam}
                competitionConfig={currentConfig}
                onSelectTeam={handleSelectTeamFromTable}
              />
            )}

            {activeTab === 'evolucion' && (
              <RivalJornadasEvolution
                stats={stats}
                selectedClubTeam={selectedClubTeam}
                competitionConfig={currentConfig}
                onSelectTeam={handleSelectTeamFromTable}
              />
            )}

            {activeTab === 'dossier' && (
              <RivalTeamDossier
                stats={stats}
                initialTeamId={selectedTeamId}
                selectedClubTeam={selectedClubTeam}
                competitionConfig={currentConfig}
                onSelectTeamId={(id) => setSelectedTeamId(id)}
                onBack={() => setActiveTab('general')}
                onSelectCompare={(tA, tB) => handleStartComparison(tA, tB)}
                onPrepareReport={handlePrepareReport}
                onOpenSimulator={handleOpenSimulator}
                onOpenPlayers={(id) => {
                  setSelectedTeamId(id);
                  setActiveTab('jugadoras');
                }}
              />
            )}

            {activeTab === 'jugadoras' && (
              <RivalTeamPlayersView
                stats={stats}
                competitionConfig={currentConfig}
                selectedClubTeam={selectedClubTeam}
                selectedTeamId={selectedTeamId}
                onSelectTeamId={(id) => setSelectedTeamId(id)}
                onOpenSyncModal={() => setIsSyncModalOpen(true)}
                onOpenCompetitionManager={() => setShowCompModal(true)}
              />
            )}

            {activeTab === 'comparador' && (
              <RivalHeadToHead
                stats={stats}
                initialTeamAId={compareTeamA}
                initialTeamBId={compareTeamB}
                selectedClubTeam={selectedClubTeam}
                competitionConfig={currentConfig}
                onSelectTeamDossier={(id) => {
                  setSelectedTeamId(id);
                  setActiveTab('dossier');
                }}
              />
            )}

            {activeTab === 'informe-estadistico' && (
              <RivalStatisticalReport
                stats={stats}
                selectedClubTeam={selectedClubTeam}
                selectedTeamId={selectedTeamId}
                competitionConfig={currentConfig}
                onSelectTeamId={(id) => setSelectedTeamId(id)}
              />
            )}
          </>
        )}
      </div>

      {/* 5. Sync & Management Modal */}
      <RivalSyncModal
        isOpen={isSyncModalOpen}
        onClose={() => setIsSyncModalOpen(false)}
        selectedClubTeam={selectedClubTeam}
        competitionConfig={currentConfig}
        onDataUpdated={() => setDataVersion(v => v + 1)}
      />

      {/* 6. Competition & URLs Manager Modal */}
      <TeamCompetitionManagerModal
        isOpen={showCompModal}
        onClose={() => setShowCompModal(false)}
        initialTeamName={selectedClubTeam}
      />

    </div>
  );
}
