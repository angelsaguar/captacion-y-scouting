import React, { useEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import {
  AlertTriangle,
  ArrowLeftRight,
  Award,
  BarChart3,
  Calendar,
  CheckCircle2,
  Eye,
  EyeOff,
  FileText,
  Filter,
  Info,
  Printer,
  ShieldAlert,
  TrendingUp,
  UserCheck,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Button } from '@/components/ui/button';
import { resolveCompetitionMatchDuration } from '@/lib/matchDuration';
import {
  getScopeParamsForTeam,
  hydrateRffmPlayerStatsFromIndexedDb,
  isSeniorCompetitionCategory,
  isValidSelectableRivalTeam,
  loadTeamPlayerStatsCache,
  PLAYER_STATS_UPDATED_EVENT,
  resolvePlayerVisibleIdentity,
} from '@/lib/rffmPlayerStatsStore';
import {
  getPlayerAssignedPosition,
  hydratePlayerPositionsFromIndexedDb,
  loadScopedPlayerPositions,
  PLAYER_POSITIONS_UPDATED_EVENT,
  PlayerPositionCode,
  savePlayerPositionAsync,
} from '@/lib/playerPositionsStore';
import {
  buildStatisticalReport,
  CalendarJornadaStatus,
  ReportPlayerRef,
  StatisticalReportData,
} from '@/lib/statisticalReportBuilder';
import { useAuthStore } from '@/store/useAuthStore';
import { TeamCompetitionConfig } from '@/types/competitions';
import { JornadaStretchFilter, JornadaStretchMode } from '@/types/rffmPlayerStats';
import { TeamCollectiveStats } from '@/types/rivals';
import { PlayerPositionSelect } from './PlayerPositionSelect';
import { ProbableLineupPitchSection } from './ProbableLineupPitchSection';
import {
  DataQualityBadge,
  executeStatisticalReportPrint,
  PrintCoverPage,
  PrintInstitutionalHeader,
  PrintSectionHeader,
  STATISTICAL_REPORT_PRINT_TITLE,
} from './StatisticalReportPrintLayout';

interface RivalStatisticalReportProps {
  stats: TeamCollectiveStats[];
  selectedClubTeam: string;
  selectedTeamId: string;
  competitionConfig: TeamCompetitionConfig;
  onSelectTeamId?: (id: string) => void;
}

const COMPARE_LINE_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ec4899'];

function JornadaStatusBadge({ status, label }: { status: CalendarJornadaStatus; label: string }) {
  const styles: Record<CalendarJornadaStatus, string> = {
    disputado:
      'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 print:bg-emerald-50 print:text-emerald-800 print:border-emerald-300',
    pendiente:
      'bg-blue-500/15 text-blue-300 border-blue-500/30 print:bg-blue-50 print:text-blue-800 print:border-blue-300',
    aplazado:
      'bg-amber-500/15 text-amber-300 border-amber-500/30 print:bg-amber-50 print:text-amber-800 print:border-amber-300',
    futura:
      'bg-slate-800 text-slate-300 border-slate-700 print:bg-slate-100 print:text-slate-700 print:border-slate-300',
    descanso:
      'bg-cyan-500/15 text-cyan-300 border-cyan-500/30 print:bg-cyan-50 print:text-cyan-800 print:border-cyan-300',
    sin_info:
      'bg-rose-500/15 text-rose-300 border-rose-500/30 print:bg-rose-50 print:text-rose-800 print:border-rose-300',
  };
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[10px] font-bold ${styles[status]}`}
    >
      {label}
    </span>
  );
}

function NarrativeBlock({ items }: { items: string[] }) {
  if (!items || items.length === 0) return null;
  return (
    <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4 space-y-2 print:bg-slate-50 print:border-slate-300 print:break-inside-avoid">
      <span className="text-[10px] font-black uppercase tracking-widest text-blue-400 print:text-slate-800 block">
        Interpretación Estadística
      </span>
      <div className="space-y-1.5 text-xs sm:text-[13px] text-slate-200 print:text-slate-900 leading-relaxed">
        {items.map((text, idx) => (
          <p key={idx}>{text}</p>
        ))}
      </div>
    </div>
  );
}

export const RivalStatisticalReport: React.FC<RivalStatisticalReportProps> = ({
  stats,
  selectedClubTeam,
  selectedTeamId,
  competitionConfig,
  onSelectTeamId,
}) => {
  const { user } = useAuthStore();
  const canRevealAuthorizedNames = Boolean(
    user && (user.role === 'admin' || user.role === 'ADMIN' || user.allowedModules?.includes('estadisticas-rivales'))
  );

  const validStats = useMemo(
    () => stats.filter((s) => isValidSelectableRivalTeam(s.team)),
    [stats]
  );

  const activeTeamStats = useMemo(
    () =>
      validStats.find((s) => s.team.id === selectedTeamId) ||
      validStats.find((s) => s.team.isMyTeam) ||
      validStats[0],
    [validStats, selectedTeamId]
  );
  const activeTeam = activeTeamStats?.team;

  const scopeSignature = useMemo(
    () =>
      [
        selectedClubTeam,
        competitionConfig.temporadaId || competitionConfig.temporada || '',
        competitionConfig.competicionId || '',
        competitionConfig.grupoId || '',
        activeTeam?.id || '',
      ].join('::'),
    [
      selectedClubTeam,
      competitionConfig.temporadaId,
      competitionConfig.temporada,
      competitionConfig.competicionId,
      competitionConfig.grupoId,
      activeTeam?.id,
    ]
  );

  const isSeniorDefaultCategory = useMemo(
    () => isSeniorCompetitionCategory(selectedClubTeam, competitionConfig.categoryName),
    [selectedClubTeam, competitionConfig.categoryName]
  );

  const [showAuthorizedNames, setShowAuthorizedNames] = useState<boolean>(() =>
    Boolean(canRevealAuthorizedNames && isSeniorDefaultCategory)
  );
  const [stretchMode, setStretchMode] = useState<JornadaStretchMode>('all');
  const [rangeFrom, setRangeFrom] = useState<number>(1);
  const [rangeTo, setRangeTo] = useState<number>(38);
  const [selectedCompareKeys, setSelectedCompareKeys] = useState<string[]>([]);
  const [compareMetric, setCompareMetric] = useState<'minutos' | 'goles' | 'participacion'>('minutos');
  const [playerCacheVersion, setPlayerCacheVersion] = useState(0);
  const [positionsVersion, setPositionsVersion] = useState(0);
  const [isPrintMode, setIsPrintMode] = useState(false);

  // Reset all team-scoped local UI states whenever club team, competition/group, or selected rival changes
  useEffect(() => {
    setStretchMode('all');
    setRangeFrom(1);
    setRangeTo(38);
    setSelectedCompareKeys([]);
    setCompareMetric('minutos');
    setShowAuthorizedNames(Boolean(canRevealAuthorizedNames && isSeniorDefaultCategory));
  }, [scopeSignature, canRevealAuthorizedNames, isSeniorDefaultCategory]);

  // Listen for external player cache and position updates (read-only refresh + permanent IndexedDB positions)
  useEffect(() => {
    const onUpdated = () => setPlayerCacheVersion((v) => v + 1);
    const onPositionsUpdated = () => setPositionsVersion((v) => v + 1);
    window.addEventListener(PLAYER_STATS_UPDATED_EVENT, onUpdated);
    window.addEventListener(PLAYER_POSITIONS_UPDATED_EVENT, onPositionsUpdated);
    void hydrateRffmPlayerStatsFromIndexedDb().catch(() => {});
    void hydratePlayerPositionsFromIndexedDb().catch(() => {});
    return () => {
      window.removeEventListener(PLAYER_STATS_UPDATED_EVENT, onUpdated);
      window.removeEventListener(PLAYER_POSITIONS_UPDATED_EVENT, onPositionsUpdated);
    };
  }, []);

  // Mark document body and document.title so Chrome print header & multi-page A4 rules never show legacy title
  useEffect(() => {
    const previousTitle = document.title;
    document.title = STATISTICAL_REPORT_PRINT_TITLE;
    document.body.setAttribute('data-stat-report-active', 'true');
    const onBeforePrint = () => setIsPrintMode(true);
    const onAfterPrint = () => setIsPrintMode(false);
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      document.title = previousTitle;
      document.body.removeAttribute('data-stat-report-active');
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
    };
  }, []);

  const showFullNamesActive = Boolean(showAuthorizedNames && canRevealAuthorizedNames);

  const stretch: JornadaStretchFilter = useMemo(() => {
    if (stretchMode === 'last5') return { mode: 'last5' };
    if (stretchMode === 'range') {
      return { mode: 'range', fromJornada: rangeFrom, toJornada: rangeTo };
    }
    return { mode: 'all' };
  }, [stretchMode, rangeFrom, rangeTo]);

  const duration = useMemo(
    () => resolveCompetitionMatchDuration(competitionConfig),
    [competitionConfig]
  );

  const activeScopeParams = useMemo(() => {
    if (!activeTeam) return null;
    return getScopeParamsForTeam(competitionConfig, activeTeam);
  }, [competitionConfig, activeTeam]);

  const playerCache = useMemo(() => {
    if (!activeTeam || !activeScopeParams) return null;
    return loadTeamPlayerStatsCache(activeScopeParams, activeTeam.name, duration.totalMinutes);
  }, [activeScopeParams, activeTeam, duration.totalMinutes, playerCacheVersion]);

  const manualPositionsMap = useMemo(() => {
    if (!activeScopeParams) return {};
    return loadScopedPlayerPositions(activeScopeParams);
  }, [activeScopeParams, positionsVersion]);

  const handleAssignPlayerPosition = async (
    player: { codjugador?: string | null; playerKey?: string | null },
    nextPosition: PlayerPositionCode | null
  ): Promise<boolean> => {
    if (!activeScopeParams || !activeTeam) return false;
    const res = await savePlayerPositionAsync({
      scope: activeScopeParams,
      teamDisplayName: activeTeam.name,
      player,
      position: nextPosition,
    });
    if (res.saved) {
      setPositionsVersion((v) => v + 1);
    }
    return res.saved;
  };

  const report: StatisticalReportData | null = useMemo(() => {
    if (!activeTeam) return null;
    return buildStatisticalReport({
      selectedClubTeam,
      competitionConfig,
      selectedTeamId: activeTeam.id,
      allCollectiveStats: stats,
      playerCache,
      manualPositionsByCodjugador: manualPositionsMap,
      stretch,
      showFullNames: showFullNamesActive,
    });
  }, [
    activeTeam,
    selectedClubTeam,
    competitionConfig,
    stats,
    playerCache,
    manualPositionsMap,
    stretch,
    showFullNamesActive,
  ]);

  // Seed default 3 players to compare when individual data exists for the active team
  useEffect(() => {
    if (!report || report.individual.players.length === 0) {
      setSelectedCompareKeys([]);
      return;
    }
    setSelectedCompareKeys((prev) => {
      const validExisting = prev.filter((k) =>
        report.individual.players.some((p) => p.playerKey === k)
      );
      if (validExisting.length > 0) return validExisting;
      return report.individual.players.slice(0, Math.min(3, report.individual.players.length)).map((p) => p.playerKey);
    });
  }, [report?.scope.teamId, report?.scope.competicionId, report?.individual.players.length]);

  const formatPlayerLabel = (
    refOrKey: ReportPlayerRef | string | undefined,
    includeDorsal = true
  ): string => {
    if (!refOrKey) return 'Participante';
    const ref =
      typeof refOrKey === 'string' ? report?.individual.playersByKey[refOrKey] : refOrKey;
    if (!ref) {
      return typeof refOrKey === 'string' ? `Participante ${refOrKey}` : 'Participante';
    }
    const resolved = resolvePlayerVisibleIdentity(
      {
        authorizedName: ref.authorizedName,
        initials: ref.initials,
        codjugador: ref.codjugador,
        dorsalMostFrequent: ref.dorsalMostFrequent,
      },
      showFullNamesActive
    );
    if (!includeDorsal || !ref.dorsalMostFrequent || ref.dorsalMostFrequent === '—') {
      return resolved.displayName;
    }
    return `${resolved.displayName} (#${ref.dorsalMostFrequent})`;
  };

  const handleJumpToSection = (sectionId: string) => {
    const el = document.getElementById(sectionId);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handlePrint = () => {
    executeStatisticalReportPrint({
      printDocumentTitle: STATISTICAL_REPORT_PRINT_TITLE,
      enterPrintMode: () => {
        try {
          flushSync(() => {
            setIsPrintMode(true);
          });
        } catch {
          setIsPrintMode(true);
        }
      },
      exitPrintMode: () => setIsPrintMode(false),
      onBlocked: () => {
        toast.warning(
          'El contenedor iframe de vista previa ha bloqueado window.print(). Abre la aplicación en una pestaña independiente del navegador para imprimir o guardar el informe en PDF A4.',
          { duration: 7000 }
        );
      },
    });
  };

  const toggleComparePlayer = (playerKey: string) => {
    setSelectedCompareKeys((prev) => {
      if (prev.includes(playerKey)) {
        return prev.filter((k) => k !== playerKey);
      }
      if (prev.length >= 4) {
        return [...prev.slice(1), playerKey];
      }
      return [...prev, playerKey];
    });
  };

  // Chart theme palette adapting cleanly between dark screen and light A4 print
  const axisTickColor = isPrintMode ? '#1e293b' : '#94a3b8';
  const gridColor = isPrintMode ? '#cbd5e1' : '#1e293b';
  const tooltipStyle = isPrintMode
    ? { backgroundColor: '#ffffff', borderColor: '#cbd5e1', color: '#0f172a', fontSize: '12px' }
    : { backgroundColor: '#020617', borderColor: '#334155', color: '#f8fafc', fontSize: '12px' };

  if (!report || validStats.length === 0) {
    return (
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-8 text-center space-y-3">
        <FileText className="w-10 h-10 text-slate-500 mx-auto" />
        <h3 className="text-lg font-black text-white">Sin datos disponibles para generar el Informe Estadístico</h3>
        <p className="text-xs text-slate-400 max-w-xl mx-auto">
          El equipo seleccionado ({selectedClubTeam}) no dispone todavía de rivales ni competición sincronizada en esta vista.
        </p>
      </div>
    );
  }

  const {
    scope,
    cover,
    executive,
    collective,
    temporal,
    discipline,
    individual,
    lineups,
    probableLineup,
    conclusions,
  } = report;

  const privacyNoticeText = isSeniorDefaultCategory
    ? showFullNamesActive
      ? 'Categoría Senior: se muestran nombres y apellidos oficiales de las actas RFFM para usuarios autorizados (tanto en pantalla como en impresión PDF).'
      : 'Acceso sin autorización para ver nombres completos: se muestran iniciales y dorsal.'
    : showFullNamesActive
      ? 'Aviso de confidencialidad (Categoría de menores): revelación manual activada por usuario autorizado; tanto en pantalla como en PDF se incluirán nombres oficiales.'
      : 'Protección de menores activada: en categorías Juvenil e inferiores se muestran exclusivamente iniciales y dorsal por defecto en pantalla, gráficos, tablas y PDF.';

  // Prepare ranking bar chart datasets (Charts 10 & 11)
  const topScorersChartData = individual.topScorers.slice(0, 8).map((p) => ({
    playerKey: p.playerKey,
    name: formatPlayerLabel(p, true),
    goles: p.goles,
    partidos: p.partidosDisputados,
  }));

  const canShowMinutesRanking = individual.minutesStatus !== 'no_disponible' && individual.topMinutes.length > 0;
  const minutesOrParticipationChartData = (
    canShowMinutesRanking ? individual.topMinutes : individual.topAppearances
  )
    .slice(0, 10)
    .map((p) => ({
      playerKey: p.playerKey,
      name: formatPlayerLabel(p, true),
      valor: canShowMinutesRanking ? p.minutosTotales : p.porcentajeParticipacion,
      participacion: p.porcentajeParticipacion,
      titularidades: p.titularidades,
    }));

  // Prepare Chart 12 dataset: individual evolution across cached jornadas
  const cachedJornadasAxis = Array.from(
    new Set(
      individual.players.flatMap((p) => p.evolucionPorJornada.map((e) => e.jornada))
    )
  ).sort((a, b) => a - b);

  const selectedComparePlayers = selectedCompareKeys
    .map((k) => individual.players.find((p) => p.playerKey === k))
    .filter((p): p is NonNullable<typeof p> => Boolean(p));

  const individualComparisonChartData = cachedJornadasAxis.map((jNum) => {
    const row: Record<string, string | number | null> = { label: `J${jNum}` };
    selectedComparePlayers.forEach((pl) => {
      const point = pl.evolucionPorJornada.find((e) => e.jornada === jNum);
      if (!point) {
        row[pl.playerKey] = null;
      } else if (compareMetric === 'minutos') {
        row[pl.playerKey] = point.integrityStatus === 'completo' ? point.minutosJugados : null;
      } else if (compareMetric === 'goles') {
        row[pl.playerKey] = point.goles;
      } else {
        row[pl.playerKey] = point.titular ? 100 : point.partidoDisputado ? 50 : 0;
      }
    });
    return row;
  });

  const minJornadaAvailable =
    collective.jornadaRows.length > 0
      ? Math.min(...collective.jornadaRows.map((r) => r.jornada))
      : 1;
  const maxJornadaAvailable =
    collective.jornadaRows.length > 0
      ? Math.max(...collective.jornadaRows.map((r) => r.jornada))
      : 30;

  return (
    <div className="statistical-report-print-root space-y-8 print:space-y-6 print:bg-white print:text-slate-950">
      {/* Screen Control Bar (hidden on print) */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 shadow-xl space-y-4 print:hidden">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-blue-500/20 text-blue-300 border border-blue-500/30">
                Informe Estadístico Oficial
              </span>
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                {scope.categoryName} ({scope.temporada})
              </span>
            </div>
            <h2 className="text-xl font-black text-white flex items-center gap-2 mt-1.5">
              <BarChart3 className="w-5 h-5 text-blue-400" />
              <span>Informe Estadístico Completo • {scope.teamShortName}</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Documento deportivo de solo lectura construido exclusivamente con los datos y actas RFFM en caché de esta competición.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canRevealAuthorizedNames && !isSeniorDefaultCategory && (
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowAuthorizedNames((v) => !v)}
                className={`text-xs font-bold rounded-xl h-10 px-3.5 cursor-pointer ${
                  showFullNamesActive
                    ? 'border-amber-500/50 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                    : 'border-slate-700 bg-slate-950 text-slate-300 hover:text-white'
                }`}
              >
                {showFullNamesActive ? (
                  <>
                    <EyeOff className="w-4 h-4 mr-1.5" />
                    <span>Ocultar nombres (menores)</span>
                  </>
                ) : (
                  <>
                    <Eye className="w-4 h-4 mr-1.5" />
                    <span>Revelar nombres (autorizado)</span>
                  </>
                )}
              </Button>
            )}

            <Button
              type="button"
              onClick={handlePrint}
              className="bg-blue-600 hover:bg-blue-500 text-white text-xs font-black uppercase tracking-wider rounded-xl h-10 px-4 cursor-pointer shadow-lg shadow-blue-950/50"
            >
              <Printer className="w-4 h-4 mr-2" />
              <span>Imprimir / Exportar PDF (A4)</span>
            </Button>
          </div>
        </div>

        {/* Team & Stretch Filters */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-5">
            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
              Equipo del Grupo a Analizar
            </label>
            <select
              value={activeTeam?.id || ''}
              onChange={(e) => onSelectTeamId?.(e.target.value)}
              className="w-full h-10 bg-slate-950 border border-slate-800 text-white text-xs font-bold rounded-xl px-3 focus:outline-none focus:border-blue-500 cursor-pointer"
            >
              {validStats.map((s) => (
                <option key={s.team.id} value={s.team.id}>
                  {s.pos}º {s.team.name} {s.team.isMyTeam ? '(Nuestro equipo)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-4">
            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1 mb-1">
              <Filter className="w-3 h-3" />
              <span>Tramo de Jornadas</span>
            </label>
            <select
              value={stretchMode}
              onChange={(e) => setStretchMode(e.target.value as JornadaStretchMode)}
              className="w-full h-10 bg-slate-950 border border-slate-800 text-white text-xs font-bold rounded-xl px-3 focus:outline-none focus:border-blue-500 cursor-pointer"
            >
              <option value="all">Temporada completa disponible</option>
              <option value="last5">Últimas 5 jornadas disputadas</option>
              <option value="range">Rango de jornadas</option>
            </select>
          </div>

          {stretchMode === 'range' ? (
            <div className="md:col-span-3 grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] font-bold uppercase text-slate-400 block mb-1">Desde J.</label>
                <input
                  type="number"
                  min={minJornadaAvailable}
                  max={maxJornadaAvailable}
                  value={rangeFrom}
                  onChange={(e) => setRangeFrom(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full h-10 bg-slate-950 border border-slate-800 text-white text-xs font-bold rounded-xl px-3"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase text-slate-400 block mb-1">Hasta J.</label>
                <input
                  type="number"
                  min={minJornadaAvailable}
                  max={maxJornadaAvailable}
                  value={rangeTo}
                  onChange={(e) => setRangeTo(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full h-10 bg-slate-950 border border-slate-800 text-white text-xs font-bold rounded-xl px-3"
                />
              </div>
            </div>
          ) : (
            <div className="md:col-span-3 flex items-center justify-end text-[11px] text-slate-400 h-10">
              <span>{cover.qualityExplanation}</span>
            </div>
          )}
        </div>
      </div>

      {/* Print-only repeating institutional header across every PDF page */}
      <table className="w-full border-collapse block print:table print-report-shell">
        <thead className="hidden print:table-header-group">
          <tr>
            <td className="p-0 pb-4 align-top text-left">
              <PrintInstitutionalHeader
                teamName={scope.teamName}
                categoryName={scope.categoryName}
                temporada={scope.temporada}
                stretchLabel={scope.stretchLabel}
                generatedAtFormatted={scope.generatedAtFormatted}
              />
            </td>
          </tr>
        </thead>
        <tbody className="block print:table-row-group">
          {/* =====================================================================
              A. PORTADA Y FICHA DEL EQUIPO
             ===================================================================== */}
          <tr className="block mb-8 print:mb-0 print:table-row print-report-cover-row print:break-after-page">
            <td className="block print:table-cell p-0 align-top">
              <PrintCoverPage
                report={report}
                privacyNoticeText={privacyNoticeText}
                onJumpToSection={handleJumpToSection}
              />
            </td>
          </tr>

          <tr className="block print:table-row print-report-shell-row">
            <td className="block print:table-cell p-0 align-top">
              <div className="space-y-8 print:space-y-6">

      {/* =====================================================================
          B. RESUMEN EJECUTIVO
         ===================================================================== */}
      <section className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-7 shadow-xl space-y-5 print:bg-white print:text-slate-950 print:border-none print:shadow-none print:p-0">
        <PrintSectionHeader
          id="sec-b"
          code="B"
          title="Resumen Ejecutivo"
          subtitle={`Balance competitivo general y rendimiento Local vs. Visitante (${scope.stretchLabel})`}
          quality={cover.collectiveQuality}
        />

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 print:grid-cols-6">
          <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] uppercase font-bold text-slate-400 print:text-slate-600 block">
              Partidos (PJ)
            </span>
            <span className="text-2xl font-black text-white print:text-slate-950">{executive.pj}</span>
            <span className="text-[11px] text-slate-400 print:text-slate-600 block">
              {executive.pg}V · {executive.pe}E · {executive.pp}D
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] uppercase font-bold text-slate-400 print:text-slate-600 block">
              Puntos y %
            </span>
            <span className="text-2xl font-black text-blue-400 print:text-slate-950">
              {executive.puntos} pts
            </span>
            <span className="text-[11px] text-slate-400 print:text-slate-600 block">
              {executive.rendimientoPct}% de {executive.puntosPosibles}
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] uppercase font-bold text-slate-400 print:text-slate-600 block">
              Goles a Favor
            </span>
            <span className="text-2xl font-black text-emerald-400 print:text-emerald-800">
              {executive.gf}
            </span>
            <span className="text-[11px] text-slate-400 print:text-slate-600 block">
              {executive.promedioGf} GF/partido
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] uppercase font-bold text-slate-400 print:text-slate-600 block">
              Goles en Contra
            </span>
            <span className="text-2xl font-black text-rose-400 print:text-rose-800">
              {executive.gc}
            </span>
            <span className="text-[11px] text-slate-400 print:text-slate-600 block">
              {executive.promedioGc} GC/partido
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] uppercase font-bold text-slate-400 print:text-slate-600 block">
              Diferencia (DG)
            </span>
            <span
              className={`text-2xl font-black ${
                executive.dg >= 0
                  ? 'text-emerald-400 print:text-emerald-800'
                  : 'text-rose-400 print:text-rose-800'
              }`}
            >
              {executive.dg >= 0 ? `+${executive.dg}` : executive.dg}
            </span>
            <span className="text-[11px] text-slate-400 print:text-slate-600 block">
              {executive.officialPosition ? `${executive.officialPosition}º en tabla` : 'Sin pos. oficial'}
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-2xl p-3.5 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] uppercase font-bold text-slate-400 print:text-slate-600 block">
              Casa / Fuera
            </span>
            <span className="text-lg font-black text-white print:text-slate-950 block leading-tight mt-0.5">
              {executive.home.rendimientoPct}% / {executive.away.rendimientoPct}%
            </span>
            <span className="text-[11px] text-slate-400 print:text-slate-600 block">
              {executive.home.pj}L • {executive.away.pj}V
            </span>
          </div>
        </div>

        {/* Local vs Away Executive Table */}
        <div className="overflow-x-auto border border-slate-800 rounded-2xl print:border-slate-300 print:break-inside-avoid">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] font-black print:bg-slate-100 print:text-slate-700">
              <tr>
                <th className="px-4 py-2.5">Condición</th>
                <th className="px-3 py-2.5 text-center">PJ</th>
                <th className="px-3 py-2.5 text-center">V</th>
                <th className="px-3 py-2.5 text-center">E</th>
                <th className="px-3 py-2.5 text-center">D</th>
                <th className="px-3 py-2.5 text-center">Pts</th>
                <th className="px-3 py-2.5 text-center">% Rend.</th>
                <th className="px-3 py-2.5 text-center">GF (Med)</th>
                <th className="px-3 py-2.5 text-center">GC (Med)</th>
                <th className="px-3 py-2.5 text-center">DG</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800 print:divide-slate-200 text-slate-200 print:text-slate-900">
              <tr>
                <td className="px-4 py-2.5 font-black">Local</td>
                <td className="px-3 py-2.5 text-center font-bold">{executive.home.pj}</td>
                <td className="px-3 py-2.5 text-center text-emerald-400 print:text-emerald-800 font-bold">{executive.home.pg}</td>
                <td className="px-3 py-2.5 text-center text-amber-400 print:text-amber-800 font-bold">{executive.home.pe}</td>
                <td className="px-3 py-2.5 text-center text-rose-400 print:text-rose-800 font-bold">{executive.home.pp}</td>
                <td className="px-3 py-2.5 text-center font-black">{executive.home.puntos}</td>
                <td className="px-3 py-2.5 text-center font-bold">{executive.home.rendimientoPct}%</td>
                <td className="px-3 py-2.5 text-center">{executive.home.gf} ({executive.home.promedioGf})</td>
                <td className="px-3 py-2.5 text-center">{executive.home.gc} ({executive.home.promedioGc})</td>
                <td className="px-3 py-2.5 text-center font-bold">
                  {executive.home.dg >= 0 ? `+${executive.home.dg}` : executive.home.dg}
                </td>
              </tr>
              <tr>
                <td className="px-4 py-2.5 font-black">Visitante</td>
                <td className="px-3 py-2.5 text-center font-bold">{executive.away.pj}</td>
                <td className="px-3 py-2.5 text-center text-emerald-400 print:text-emerald-800 font-bold">{executive.away.pg}</td>
                <td className="px-3 py-2.5 text-center text-amber-400 print:text-amber-800 font-bold">{executive.away.pe}</td>
                <td className="px-3 py-2.5 text-center text-rose-400 print:text-rose-800 font-bold">{executive.away.pp}</td>
                <td className="px-3 py-2.5 text-center font-black">{executive.away.puntos}</td>
                <td className="px-3 py-2.5 text-center font-bold">{executive.away.rendimientoPct}%</td>
                <td className="px-3 py-2.5 text-center">{executive.away.gf} ({executive.away.promedioGf})</td>
                <td className="px-3 py-2.5 text-center">{executive.away.gc} ({executive.away.promedioGc})</td>
                <td className="px-3 py-2.5 text-center font-bold">
                  {executive.away.dg >= 0 ? `+${executive.away.dg}` : executive.away.dg}
                </td>
              </tr>
              <tr className="bg-slate-950/60 print:bg-slate-50 font-black">
                <td className="px-4 py-2.5">Global</td>
                <td className="px-3 py-2.5 text-center">{executive.pj}</td>
                <td className="px-3 py-2.5 text-center">{executive.pg}</td>
                <td className="px-3 py-2.5 text-center">{executive.pe}</td>
                <td className="px-3 py-2.5 text-center">{executive.pp}</td>
                <td className="px-3 py-2.5 text-center">{executive.puntos}</td>
                <td className="px-3 py-2.5 text-center">{executive.rendimientoPct}%</td>
                <td className="px-3 py-2.5 text-center">{executive.gf} ({executive.promedioGf})</td>
                <td className="px-3 py-2.5 text-center">{executive.gc} ({executive.promedioGc})</td>
                <td className="px-3 py-2.5 text-center">
                  {executive.dg >= 0 ? `+${executive.dg}` : executive.dg}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <NarrativeBlock items={executive.narrative} />
      </section>

      {/* =====================================================================
          C. RENDIMIENTO COLECTIVO
         ===================================================================== */}
      <section className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-7 shadow-xl space-y-6 print:bg-white print:text-slate-950 print:border-none print:shadow-none print:p-0 print:break-before-page">
        <PrintSectionHeader
          id="sec-c"
          code="C"
          title="Rendimiento Colectivo"
          subtitle="Evolución jornada a jornada, rachas, porterías a cero, marcadores frecuentes y localía"
          quality={cover.collectiveQuality}
        />

        {/* Collective secondary KPIs */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 print:grid-cols-6">
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] font-bold uppercase text-slate-400 print:text-slate-600 block">
              Racha Actual
            </span>
            <span className="text-xs font-black text-white print:text-slate-950 block mt-1">
              {collective.streaks.currentLabel}
            </span>
          </div>
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] font-bold uppercase text-slate-400 print:text-slate-600 block">
              Mejor Racha V / Inv.
            </span>
            <span className="text-sm font-black text-emerald-400 print:text-emerald-800 block mt-1">
              {collective.streaks.bestWinStreak}V / {collective.streaks.bestUnbeatenStreak} inv.
            </span>
          </div>
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] font-bold uppercase text-slate-400 print:text-slate-600 block">
              Peor Racha D / Sin Ganar
            </span>
            <span className="text-sm font-black text-rose-400 print:text-rose-800 block mt-1">
              {collective.streaks.bestLossStreak}D / {collective.streaks.bestWinlessStreak} s/g
            </span>
          </div>
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] font-bold uppercase text-slate-400 print:text-slate-600 block">
              Porterías a Cero
            </span>
            <span className="text-sm font-black text-cyan-400 print:text-cyan-800 block mt-1">
              {collective.cleanSheets.count} ({collective.cleanSheets.pct}%)
            </span>
          </div>
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] font-bold uppercase text-slate-400 print:text-slate-600 block">
              Partidos Sin Marcar
            </span>
            <span className="text-sm font-black text-amber-400 print:text-amber-800 block mt-1">
              {collective.failedToScore.count} ({collective.failedToScore.pct}%)
            </span>
          </div>
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] font-bold uppercase text-slate-400 print:text-slate-600 block">
              Remontadas / Vent. Perd.
            </span>
            <span className="text-sm font-black text-white print:text-slate-950 block mt-1">
              {collective.comebacks.total} / {collective.leadsLost.total}
            </span>
          </div>
        </div>

        {/* Charts 1 & 2 */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 print:grid-cols-2">
          {/* Chart 1: Points Evolution */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 print:bg-white print:border-slate-300 print:break-inside-avoid">
            <div className="mb-3">
              <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950">
                1. Evolución de Puntos por Jornada y Acumulados
              </h4>
              <p className="text-[11px] text-slate-400 print:text-slate-600">
                Barras: puntos sumados en cada jornada (3/1/0). Línea: total acumulado (no se estiman posiciones históricas).
              </p>
            </div>
            <div className="h-60 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart
                  data={collective.playedMatches.map((m) => ({
                    label: `J${m.jornada}`,
                    puntosPartido: m.puntosPartido ?? 0,
                    puntosAcumulados: m.puntosAcumulados,
                  }))}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />
                  <XAxis dataKey="label" tick={{ fill: axisTickColor, fontSize: 10 }} />
                  <YAxis yAxisId="left" tick={{ fill: axisTickColor, fontSize: 10 }} />
                  <YAxis
                    yAxisId="right"
                    orientation="right"
                    domain={[0, 3]}
                    ticks={[0, 1, 3]}
                    tick={{ fill: axisTickColor, fontSize: 10 }}
                  />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Bar
                    yAxisId="right"
                    dataKey="puntosPartido"
                    name="Pts jornada"
                    fill="#38bdf8"
                    radius={[4, 4, 0, 0]}
                    isAnimationActive={false}
                  />
                  <Line
                    yAxisId="left"
                    type="monotone"
                    dataKey="puntosAcumulados"
                    name="Pts acumulados"
                    stroke="#2563eb"
                    strokeWidth={2.5}
                    dot={{ r: 3 }}
                    isAnimationActive={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Chart 2: GF & GC Evolution */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 print:bg-white print:border-slate-300 print:break-inside-avoid">
            <div className="mb-3">
              <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950">
                2. Evolución de Goles a Favor y en Contra por Jornada
              </h4>
              <p className="text-[11px] text-slate-400 print:text-slate-600">
                Comparativa goleadora partido a partido en los encuentros disputados.
              </p>
            </div>
            <div className="h-60 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart
                  data={collective.playedMatches.map((m) => ({
                    label: `J${m.jornada}`,
                    gf: m.gf ?? 0,
                    gc: m.gc ?? 0,
                  }))}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />
                  <XAxis dataKey="label" tick={{ fill: axisTickColor, fontSize: 10 }} />
                  <YAxis allowDecimals={false} tick={{ fill: axisTickColor, fontSize: 10 }} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Line
                    type="monotone"
                    dataKey="gf"
                    name="Goles a favor"
                    stroke="#10b981"
                    strokeWidth={2.5}
                    dot={{ r: 3 }}
                    isAnimationActive={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="gc"
                    name="Goles en contra"
                    stroke="#ef4444"
                    strokeWidth={2.5}
                    dot={{ r: 3 }}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        {/* Charts 3 & 4 */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 print:grid-cols-2">
          {/* Chart 3: Home vs Away */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 print:bg-white print:border-slate-300 print:break-inside-avoid">
            <div className="mb-3">
              <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950">
                3. Comparativa Local vs. Visitante
              </h4>
              <p className="text-[11px] text-slate-400 print:text-slate-600">
                Promedios por partido en casa ({executive.home.pj} PJ) frente a domicilio ({executive.away.pj} PJ).
              </p>
            </div>
            <div className="h-56 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={collective.homeVsAwayComparison}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />
                  <XAxis dataKey="metric" tick={{ fill: axisTickColor, fontSize: 10 }} />
                  <YAxis tick={{ fill: axisTickColor, fontSize: 10 }} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Bar dataKey="Local" fill="#3b82f6" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                  <Bar dataKey="Visitante" fill="#8b5cf6" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Chart 4: Outcomes Pie + Scoreline Frequency Table */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 print:bg-white print:border-slate-300 print:break-inside-avoid space-y-3">
            <div>
              <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950">
                4. Distribución de Resultados (V / E / D) y Marcadores Frecuentes
              </h4>
              <p className="text-[11px] text-slate-400 print:text-slate-600">
                Proporción de signos y resultados exactos más repetidos.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
              <div className="h-44 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={collective.outcomeDistribution.filter((d) => d.value > 0)}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={34}
                      outerRadius={58}
                      paddingAngle={3}
                      isAnimationActive={false}
                      label={({ name, pct }) => `${name}: ${pct}%`}
                    >
                      {collective.outcomeDistribution
                        .filter((d) => d.value > 0)
                        .map((entry) => (
                          <Cell key={entry.name} fill={entry.color} />
                        ))}
                    </Pie>
                    <Tooltip contentStyle={tooltipStyle} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="max-h-44 overflow-y-auto border border-slate-800 rounded-xl print:border-slate-300">
                <table className="w-full text-[11px]">
                  <thead className="bg-slate-900 text-slate-400 uppercase font-bold print:bg-slate-100 print:text-slate-700">
                    <tr>
                      <th className="px-2.5 py-1.5 text-left">Marcador</th>
                      <th className="px-2 py-1.5 text-center">Veces</th>
                      <th className="px-2.5 py-1.5 text-right">%</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 print:divide-slate-200 text-slate-200 print:text-slate-900">
                    {collective.scorelineFrequencies.slice(0, 8).map((sf) => (
                      <tr key={sf.scoreline}>
                        <td className="px-2.5 py-1 font-mono font-bold">
                          {sf.scoreline}{' '}
                          <span className="text-[9px] text-slate-400 print:text-slate-600">
                            ({sf.outcome})
                          </span>
                        </td>
                        <td className="px-2 py-1 text-center font-bold">{sf.count}</td>
                        <td className="px-2.5 py-1 text-right">{sf.pct}%</td>
                      </tr>
                    ))}
                    {collective.scorelineFrequencies.length === 0 && (
                      <tr>
                        <td colSpan={3} className="px-3 py-3 text-center text-slate-500">
                          Sin resultados en el tramo
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>

        {/* Full Jornada-by-Jornada Calendar Table */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950 flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-blue-400 print:text-slate-800" />
              <span>Detalle de Resultados y Estado del Calendario por Jornada</span>
            </h4>
            {cover.futureUnloadedRoundsCount > 0 && (
              <span className="text-[11px] text-slate-400 print:text-slate-600">
                + {cover.futureUnloadedRoundsCount} jornadas futuras estimadas sin calendario cargado en caché
              </span>
            )}
          </div>
          <div className="overflow-x-auto border border-slate-800 rounded-2xl print:border-slate-300">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] font-black print:bg-slate-100 print:text-slate-700">
                <tr>
                  <th className="px-3 py-2">Jor.</th>
                  <th className="px-3 py-2">Fecha</th>
                  <th className="px-3 py-2">Cond.</th>
                  <th className="px-3 py-2">Rival / Situación</th>
                  <th className="px-3 py-2 text-center">Marcador</th>
                  <th className="px-3 py-2 text-center">Signo</th>
                  <th className="px-3 py-2 text-center">Pts Acum.</th>
                  <th className="px-3 py-2">Estado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800 print:divide-slate-200 text-slate-200 print:text-slate-900">
                {collective.jornadaRows.map((row, idx) => (
                  <tr key={`${row.jornada}-${idx}`} className="print:break-inside-avoid">
                    <td className="px-3 py-2 font-black">J{row.jornada}</td>
                    <td className="px-3 py-2 text-[11px] text-slate-400 print:text-slate-600 whitespace-nowrap">
                      {row.fecha || '—'}
                    </td>
                    <td className="px-3 py-2 text-[11px] font-bold">
                      {row.esLocal === null ? '—' : row.esLocal ? 'Local' : 'Visitante'}
                    </td>
                    <td className="px-3 py-2 font-bold">{row.rivalName}</td>
                    <td className="px-3 py-2 text-center font-mono font-black">
                      {row.gf !== null && row.gc !== null ? `${row.gf} - ${row.gc}` : '—'}
                    </td>
                    <td className="px-3 py-2 text-center font-black">
                      {row.resultado ? (
                        <span
                          className={`inline-flex w-6 h-6 items-center justify-center rounded-md text-[11px] ${
                            row.resultado === 'V'
                              ? 'bg-emerald-500/20 text-emerald-300 print:bg-emerald-100 print:text-emerald-900'
                              : row.resultado === 'E'
                                ? 'bg-amber-500/20 text-amber-300 print:bg-amber-100 print:text-amber-900'
                                : 'bg-rose-500/20 text-rose-300 print:bg-rose-100 print:text-rose-900'
                          }`}
                        >
                          {row.resultado}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-3 py-2 text-center font-bold">{row.puntosAcumulados}</td>
                    <td className="px-3 py-2">
                      <JornadaStatusBadge status={row.status} label={row.statusLabel} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <NarrativeBlock items={collective.narrative} />
      </section>

      {/* =====================================================================
          D. ANÁLISIS TEMPORAL
         ===================================================================== */}
      <section className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-7 shadow-xl space-y-6 print:bg-white print:text-slate-950 print:border-none print:shadow-none print:p-0 print:break-before-page">
        <PrintSectionHeader
          id="sec-d"
          code="D"
          title="Análisis Temporal"
          subtitle={`Goles por franjas de 15', rendimiento 1ª vs. 2ª parte y sustituciones (${scope.matchDurationMinutes}' reglamentarios)`}
          quality={temporal.hasEventData ? cover.collectiveQuality : 'no_disponible'}
        />

        {!temporal.hasEventData ? (
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-5 text-xs text-slate-300 print:bg-slate-50 print:border-slate-300 print:text-slate-800">
            No existen eventos temporales (minutos de goles o sustituciones) procedentes de actas cerradas en caché para este tramo.
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 print:grid-cols-4">
              <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 print:bg-slate-50 print:border-slate-300">
                <span className="text-[10px] font-bold uppercase text-slate-400 print:text-slate-600 block">
                  Mayor Producción
                </span>
                <span className="text-base font-black text-emerald-400 print:text-emerald-800 block mt-0.5">
                  {temporal.peakProductionInterval
                    ? `${temporal.peakProductionInterval.franja} (${temporal.peakProductionInterval.gf} GF)`
                    : 'N/D'}
                </span>
              </div>
              <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 print:bg-slate-50 print:border-slate-300">
                <span className="text-[10px] font-bold uppercase text-slate-400 print:text-slate-600 block">
                  Mayor Vulnerabilidad
                </span>
                <span className="text-base font-black text-rose-400 print:text-rose-800 block mt-0.5">
                  {temporal.peakVulnerabilityInterval
                    ? `${temporal.peakVulnerabilityInterval.franja} (${temporal.peakVulnerabilityInterval.gc} GC)`
                    : 'N/D'}
                </span>
              </div>
              <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 print:bg-slate-50 print:border-slate-300">
                <span className="text-[10px] font-bold uppercase text-slate-400 print:text-slate-600 block">
                  1ª Parte vs. 2ª Parte
                </span>
                <span className="text-sm font-black text-white print:text-slate-950 block mt-0.5">
                  1ª: {temporal.firstHalf.gf}-{temporal.firstHalf.gc} • 2ª: {temporal.secondHalf.gf}-{temporal.secondHalf.gc}
                </span>
              </div>
              <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 print:bg-slate-50 print:border-slate-300">
                <span className="text-[10px] font-bold uppercase text-slate-400 print:text-slate-600 block">
                  Sustituciones ({temporal.subs.total})
                </span>
                <span className="text-sm font-black text-purple-400 print:text-purple-800 block mt-0.5">
                  {temporal.subs.avgFirstSubMinute !== null
                    ? `1er cambio: ${temporal.subs.avgFirstSubMinute}'`
                    : `${temporal.subs.avgPerMatch}/partido`}
                </span>
              </div>
            </div>

            {/* Charts 5, 6 & 7 */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 print:grid-cols-2">
              {/* Chart 5: Goals by 15-min intervals */}
              <div className="lg:col-span-2 print:col-span-2 bg-slate-950/70 border border-slate-800 rounded-2xl p-4 print:bg-white print:border-slate-300 print:break-inside-avoid">
                <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950 mb-1">
                  5. Goles a Favor y en Contra por Franjas Temporales
                </h4>
                <p className="text-[11px] text-slate-400 print:text-slate-600 mb-3">
                  Distribución temporal sobre {temporal.closedActasCount} actas cerradas.
                </p>
                <div className="h-56 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={temporal.goalsByInterval}>
                      <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />
                      <XAxis dataKey="franja" tick={{ fill: axisTickColor, fontSize: 10 }} />
                      <YAxis allowDecimals={false} tick={{ fill: axisTickColor, fontSize: 10 }} />
                      <Tooltip contentStyle={tooltipStyle} />
                      <Legend wrapperStyle={{ fontSize: '11px' }} />
                      <Bar dataKey="gf" name="Goles a favor" fill="#10b981" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                      <Bar dataKey="gc" name="Goles en contra" fill="#ef4444" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Chart 6: 1st Half vs 2nd Half */}
              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 print:bg-white print:border-slate-300 print:break-inside-avoid">
                <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950 mb-1">
                  6. Comparativa 1ª vs. 2ª Parte
                </h4>
                <p className="text-[11px] text-slate-400 print:text-slate-600 mb-3">
                  Balance goleador por periodo.
                </p>
                <div className="h-56 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={[
                        {
                          periodo: `1ª Parte (1-${scope.halfDurationMinutes}')`,
                          GF: temporal.firstHalf.gf,
                          GC: temporal.firstHalf.gc,
                        },
                        {
                          periodo: `2ª Parte (${scope.halfDurationMinutes + 1}-${scope.matchDurationMinutes}')`,
                          GF: temporal.secondHalf.gf,
                          GC: temporal.secondHalf.gc,
                        },
                      ]}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />
                      <XAxis dataKey="periodo" tick={{ fill: axisTickColor, fontSize: 10 }} />
                      <YAxis allowDecimals={false} tick={{ fill: axisTickColor, fontSize: 10 }} />
                      <Tooltip contentStyle={tooltipStyle} />
                      <Legend wrapperStyle={{ fontSize: '11px' }} />
                      <Bar dataKey="GF" name="Goles a favor" fill="#10b981" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                      <Bar dataKey="GC" name="Goles en contra" fill="#ef4444" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Chart 7: Substitutions by interval */}
              <div className="lg:col-span-3 print:col-span-1 bg-slate-950/70 border border-slate-800 rounded-2xl p-4 print:bg-white print:border-slate-300 print:break-inside-avoid">
                <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950 mb-1">
                  7. Sustituciones por Periodos y Franjas de Minuto
                </h4>
                <p className="text-[11px] text-slate-400 print:text-slate-600 mb-3">
                  1ª Parte: {temporal.subs.firstHalf} • Descanso: {temporal.subs.halftime} • 2ª Parte: {temporal.subs.secondHalf}
                  {temporal.subs.avgSubMinute !== null ? ` • Minuto medio global: ${temporal.subs.avgSubMinute}'` : ''}
                </p>
                <div className="h-52 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={temporal.subs.byInterval}>
                      <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />
                      <XAxis dataKey="franja" tick={{ fill: axisTickColor, fontSize: 10 }} />
                      <YAxis allowDecimals={false} tick={{ fill: axisTickColor, fontSize: 10 }} />
                      <Tooltip contentStyle={tooltipStyle} />
                      <Bar dataKey="count" name="Cambios realizados" radius={[4, 4, 0, 0]} isAnimationActive={false}>
                        {temporal.subs.byInterval.map((entry) => (
                          <Cell
                            key={entry.franja}
                            fill={entry.isHalftime ? '#f59e0b' : '#8b5cf6'}
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          </>
        )}

        <NarrativeBlock items={temporal.narrative} />
      </section>

      {/* =====================================================================
          E. DISCIPLINA
         ===================================================================== */}
      <section className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-7 shadow-xl space-y-6 print:bg-white print:text-slate-950 print:border-none print:shadow-none print:p-0 print:break-before-page">
        <PrintSectionHeader
          id="sec-e"
          code="E"
          title="Disciplina y Juego Limpio"
          subtitle="Tarjetas por jornada, distribución temporal y jugadores con mayor incidencia disciplinaria"
          quality={discipline.status}
        />

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 print:grid-cols-5">
          <div className="bg-slate-950/80 border border-amber-500/20 rounded-2xl p-3 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] font-bold uppercase text-amber-400 print:text-amber-800 block">Amarillas</span>
            <span className="text-2xl font-black text-amber-400 print:text-amber-800">{discipline.amarillas}</span>
          </div>
          <div className="bg-slate-950/80 border border-orange-500/20 rounded-2xl p-3 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] font-bold uppercase text-orange-400 print:text-orange-800 block">Dobles Amarillas</span>
            <span className="text-2xl font-black text-orange-400 print:text-orange-800">{discipline.doblesAmarillas}</span>
          </div>
          <div className="bg-slate-950/80 border border-rose-500/20 rounded-2xl p-3 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] font-bold uppercase text-rose-400 print:text-rose-800 block">Rojas Directas</span>
            <span className="text-2xl font-black text-rose-400 print:text-rose-800">{discipline.rojasDirectas}</span>
          </div>
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] font-bold uppercase text-slate-400 print:text-slate-600 block">Media / Partido</span>
            <span className="text-2xl font-black text-white print:text-slate-950">{discipline.promedioPorPartido}</span>
          </div>
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 print:bg-slate-50 print:border-slate-300">
            <span className="text-[10px] font-bold uppercase text-slate-400 print:text-slate-600 block">Pts Fair Play</span>
            <span className="text-2xl font-black text-white print:text-slate-950">{discipline.puntosFairPlay}</span>
          </div>
        </div>

        {/* Charts 8 & 9 */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 print:grid-cols-2">
          {/* Chart 8: Cards by Jornada */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 print:bg-white print:border-slate-300 print:break-inside-avoid">
            <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950 mb-1">
              8. Evolución Disciplinaria por Jornada
            </h4>
            <p className="text-[11px] text-slate-400 print:text-slate-600 mb-3">
              Tarjetas registradas en cada jornada disputada.
            </p>
            <div className="h-56 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={discipline.byJornada}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />
                  <XAxis dataKey="label" tick={{ fill: axisTickColor, fontSize: 10 }} />
                  <YAxis allowDecimals={false} tick={{ fill: axisTickColor, fontSize: 10 }} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Bar dataKey="amarillas" stackId="c" name="Amarillas" fill="#f59e0b" isAnimationActive={false} />
                  <Bar dataKey="doblesAmarillas" stackId="c" name="2ª Amarilla" fill="#f97316" isAnimationActive={false} />
                  <Bar dataKey="rojasDirectas" stackId="c" name="Rojas Directas" fill="#ef4444" isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Chart 9: Cards by Match Period */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 print:bg-white print:border-slate-300 print:break-inside-avoid">
            <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950 mb-1">
              9. Tarjetas y Expulsiones por Franjas Temporales
            </h4>
            <p className="text-[11px] text-slate-400 print:text-slate-600 mb-3">
              1ª Parte: {temporal.cardsByHalf.firstHalf} tarjetas • 2ª Parte: {temporal.cardsByHalf.secondHalf} tarjetas.
            </p>
            <div className="h-56 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={temporal.cardsByInterval}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />
                  <XAxis dataKey="franja" tick={{ fill: axisTickColor, fontSize: 10 }} />
                  <YAxis allowDecimals={false} tick={{ fill: axisTickColor, fontSize: 10 }} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Bar dataKey="amarillas" stackId="p" name="Amarillas" fill="#f59e0b" isAnimationActive={false} />
                  <Bar dataKey="doblesAmarillas" stackId="p" name="2ª Amarilla" fill="#f97316" isAnimationActive={false} />
                  <Bar dataKey="rojasDirectas" stackId="p" name="Rojas Directas" fill="#ef4444" isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        {/* Most Booked Players Table */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950 flex items-center gap-1.5">
              <ShieldAlert className="w-3.5 h-3.5 text-amber-400 print:text-amber-800" />
              <span>Jugadores con Mayor Carga Disciplinaria</span>
            </h4>
            <DataQualityBadge level={discipline.individualStatus} />
          </div>
          {discipline.individualStatus === 'no_disponible' ? (
            <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4 text-xs text-slate-400 print:bg-slate-50 print:border-slate-300 print:text-slate-700">
              Desglose individual de tarjetas no disponible: no existen actas individuales de este equipo almacenadas en caché local.
            </div>
          ) : discipline.topBookedPlayers.length === 0 ? (
            <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4 text-xs text-slate-400 print:bg-slate-50 print:border-slate-300 print:text-slate-700">
              Sin jugadores amonestados ni expulsados en las actas cacheadas del tramo.
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-800 rounded-2xl print:border-slate-300">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] font-black print:bg-slate-100 print:text-slate-700">
                  <tr>
                    <th className="px-3 py-2">Participante</th>
                    <th className="px-3 py-2 text-center">Dorsal</th>
                    <th className="px-3 py-2 text-center">PJ</th>
                    <th className="px-3 py-2 text-center">Amarillas</th>
                    <th className="px-3 py-2 text-center">2ª Amarilla</th>
                    <th className="px-3 py-2 text-center">Rojas</th>
                    <th className="px-3 py-2 text-center">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 print:divide-slate-200 text-slate-200 print:text-slate-900">
                  {discipline.topBookedPlayers.map((p) => {
                    const tot = p.tarjetasAmarillas + p.doblesAmarillas + p.tarjetasRojas;
                    return (
                      <tr key={p.playerKey} className="print:break-inside-avoid">
                        <td className="px-3 py-2 font-bold">
                          {formatPlayerLabel(individual.playersByKey[p.playerKey], false)}
                        </td>
                        <td className="px-3 py-2 text-center font-mono">#{p.dorsalMostFrequent}</td>
                        <td className="px-3 py-2 text-center">{p.partidosDisputados}</td>
                        <td className="px-3 py-2 text-center font-bold text-amber-400 print:text-amber-800">
                          {p.tarjetasAmarillas}
                        </td>
                        <td className="px-3 py-2 text-center font-bold text-orange-400 print:text-orange-800">
                          {p.doblesAmarillas}
                        </td>
                        <td className="px-3 py-2 text-center font-bold text-rose-400 print:text-rose-800">
                          {p.tarjetasRojas}
                        </td>
                        <td className="px-3 py-2 text-center font-black">{tot}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <NarrativeBlock items={discipline.narrative} />
      </section>

      {/* =====================================================================
          F. RENDIMIENTO INDIVIDUAL
         ===================================================================== */}
      <section className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-7 shadow-xl space-y-6 print:bg-white print:text-slate-950 print:border-none print:shadow-none print:p-0 print:break-before-page">
        <PrintSectionHeader
          id="sec-f"
          code="F"
          title="Rendimiento Individual"
          subtitle="Minutaje íntegro, titularidades, participación, goles, tarjetas y comparativa evolutiva"
          quality={individual.status}
          qualityLabel={
            individual.status === 'no_disponible'
              ? 'Caché individual no disponible'
              : individual.minutesStatus === 'completo'
                ? 'Completo (minutaje íntegro)'
                : 'Parcial (revisar integridad)'
          }
        />

        {individual.status === 'no_disponible' ? (
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-5 space-y-2 print:bg-slate-50 print:border-slate-300">
            <div className="flex items-center gap-2 text-amber-400 print:text-amber-800 font-black text-xs uppercase">
              <AlertTriangle className="w-4 h-4" />
              <span>Datos individuales no disponibles en caché local</span>
            </div>
            <p className="text-xs text-slate-300 print:text-slate-700 leading-relaxed">
              Este informe trabaja exclusivamente en modo lectura sobre los datos ya descargados para evitar peticiones automáticas a la RFFM. Si deseas incorporar el desglose individual, descarga primero las actas desde la pestaña <strong>Jugadoras</strong>.
            </p>
          </div>
        ) : (
          <>
            {/* Minute integrity banner */}
            {individual.minutesStatus !== 'completo' && (
              <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-3.5 text-xs text-amber-200 print:bg-amber-50 print:border-amber-300 print:text-amber-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 print:text-amber-700 flex-shrink-0 mt-0.5" />
                <div>
                  <strong>Integridad de minutos ({individual.minutesStatus === 'parcial' ? 'Parcial' : 'No disponible'}):</strong>{' '}
                  {individual.completeMinutesMatchesCount} de {individual.actasCachedCount} actas cacheadas disponen de minutaje completo.
                  Las {individual.incompleteMinutesMatchesCount} actas incompletas no se estiman ni se incluyen en promedios de minutos.
                </div>
              </div>
            )}

            {/* Charts 10 & 11 */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 print:grid-cols-2">
              {/* Chart 10: Top Scorers */}
              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 print:bg-white print:border-slate-300 print:break-inside-avoid">
                <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950 mb-1">
                  10. Ranking de Goleadores ({individual.topScorers.length})
                </h4>
                <p className="text-[11px] text-slate-400 print:text-slate-600 mb-3">
                  Excluye goles en propia puerta (tipo 102) conforme a actas RFFM.
                </p>
                {topScorersChartData.length === 0 ? (
                  <div className="h-52 flex items-center justify-center text-xs text-slate-500">
                    Sin goleadores registrados en las actas cacheadas.
                  </div>
                ) : (
                  <div className="h-60 w-full min-w-0">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={topScorersChartData}
                        layout="vertical"
                        margin={{ left: 10, right: 20 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />
                        <XAxis type="number" allowDecimals={false} tick={{ fill: axisTickColor, fontSize: 10 }} />
                        <YAxis
                          type="category"
                          dataKey="name"
                          width={125}
                          tick={{ fill: axisTickColor, fontSize: 10 }}
                        />
                        <Tooltip contentStyle={tooltipStyle} />
                        <Bar dataKey="goles" name="Goles" fill="#10b981" radius={[0, 4, 4, 0]} isAnimationActive={false} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>

              {/* Chart 11: Top Minutes OR Participation */}
              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 print:bg-white print:border-slate-300 print:break-inside-avoid">
                <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950 mb-1">
                  {canShowMinutesRanking
                    ? `11. Ranking de Minutos (${individual.completeMinutesMatchesCount}/${individual.actasCachedCount} actas completas)`
                    : '11. Ranking de % Participación (Minutaje no completo)'}
                </h4>
                <p className="text-[11px] text-slate-400 print:text-slate-600 mb-3">
                  {canShowMinutesRanking
                    ? 'Suma exclusiva de partidos con integridad de minutos verificada.'
                    : 'No se muestran minutos al no haber actas con minutaje completo.'}
                </p>
                <div className="h-60 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={minutesOrParticipationChartData}
                      layout="vertical"
                      margin={{ left: 10, right: 20 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />
                      <XAxis type="number" tick={{ fill: axisTickColor, fontSize: 10 }} />
                      <YAxis
                        type="category"
                        dataKey="name"
                        width={125}
                        tick={{ fill: axisTickColor, fontSize: 10 }}
                      />
                      <Tooltip contentStyle={tooltipStyle} />
                      <Bar
                        dataKey="valor"
                        name={canShowMinutesRanking ? 'Minutos totales' : '% Participación'}
                        fill={canShowMinutesRanking ? '#3b82f6' : '#06b6d4'}
                        radius={[0, 4, 4, 0]}
                        isAnimationActive={false}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            {/* Chart 12: Multi-player Evolution Selector & Chart */}
            <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 print:bg-white print:border-slate-300 print:break-inside-avoid">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950">
                    12. Evolución Individual Comparada por Jornada (máx. 4 jugadores)
                  </h4>
                  <p className="text-[11px] text-slate-400 print:text-slate-600">
                    Comparación jornada a jornada sobre las actas cacheadas.
                  </p>
                </div>
                <select
                  value={compareMetric}
                  onChange={(e) => setCompareMetric(e.target.value as any)}
                  className="h-8 bg-slate-900 border border-slate-700 text-xs font-bold text-white rounded-lg px-2.5 print:hidden cursor-pointer"
                >
                  <option value="minutos">Minutos jugados (solo completos)</option>
                  <option value="goles">Goles por jornada</option>
                  <option value="participacion">Rol (100=Titular, 50=Sup. juega, 0=No juega)</option>
                </select>
              </div>

              {/* Player selection chips (hidden on print; Legend shows selected players) */}
              <div className="flex flex-wrap gap-1.5 print:hidden">
                {individual.players.slice(0, 22).map((pl) => {
                  const selected = selectedCompareKeys.includes(pl.playerKey);
                  return (
                    <button
                      key={pl.playerKey}
                      type="button"
                      onClick={() => toggleComparePlayer(pl.playerKey)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                        selected
                          ? 'bg-blue-600 text-white border-blue-400'
                          : 'bg-slate-900 text-slate-300 border-slate-800 hover:border-slate-600'
                      }`}
                    >
                      {formatPlayerLabel(individual.playersByKey[pl.playerKey], true)}
                    </button>
                  );
                })}
              </div>

              <div className="h-60 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={individualComparisonChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />
                    <XAxis dataKey="label" tick={{ fill: axisTickColor, fontSize: 10 }} />
                    <YAxis allowDecimals={false} tick={{ fill: axisTickColor, fontSize: 10 }} />
                    <Tooltip contentStyle={tooltipStyle} />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    {selectedComparePlayers.map((pl, idx) => (
                      <Line
                        key={pl.playerKey}
                        type="monotone"
                        dataKey={pl.playerKey}
                        name={formatPlayerLabel(individual.playersByKey[pl.playerKey], true)}
                        stroke={COMPARE_LINE_COLORS[idx % COMPARE_LINE_COLORS.length]}
                        strokeWidth={2.2}
                        connectNulls={false}
                        dot={{ r: 3 }}
                        isAnimationActive={false}
                      />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Full Individual Table */}
            <div className="overflow-x-auto border border-slate-800 rounded-2xl print:border-slate-300">
              <table className="w-full text-[11px] text-left">
                <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] font-black print:bg-slate-100 print:text-slate-700">
                  <tr>
                    <th className="px-3 py-2">Participante</th>
                    <th className="px-2 py-2">POSICIÓN</th>
                    <th className="px-2 py-2 text-center">Dorsal</th>
                    <th className="px-2 py-2 text-center">Conv</th>
                    <th className="px-2 py-2 text-center">PJ</th>
                    <th className="px-2 py-2 text-center">Tit</th>
                    <th className="px-2 py-2 text-center">Sup (J/NJ)</th>
                    <th className="px-2 py-2 text-center">% Part</th>
                    <th className="px-2 py-2 text-center">Min</th>
                    <th className="px-2 py-2 text-center">Med/p</th>
                    <th className="px-2 py-2 text-center">Goles</th>
                    <th className="px-2 py-2 text-center">TA / 2ª / TR</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 print:divide-slate-200 text-slate-200 print:text-slate-900">
                  {individual.players.map((p) => {
                    const hasValidMin = p.partidosConMinutosCompletos > 0;
                    const playerLabel = formatPlayerLabel(individual.playersByKey[p.playerKey], false);
                    const assignedManualPos = getPlayerAssignedPosition(manualPositionsMap, {
                      codjugador: p.codjugador,
                      playerKey: p.playerKey,
                    });
                    return (
                      <tr key={p.playerKey} className="print:break-inside-avoid">
                        <td className="px-3 py-2 font-bold">
                          {playerLabel}
                          {p.esPortera && (
                            <span className="ml-1.5 text-[9px] px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 print:bg-slate-200 print:text-slate-800 font-black">
                              POR
                            </span>
                          )}
                        </td>
                        <td className="px-2 py-2 whitespace-nowrap">
                          <PlayerPositionSelect
                            compact
                            value={assignedManualPos}
                            playerLabel={playerLabel}
                            onChange={(nextPos) =>
                              handleAssignPlayerPosition(
                                { codjugador: p.codjugador, playerKey: p.playerKey },
                                nextPos
                              )
                            }
                          />
                        </td>
                        <td className="px-2 py-2 text-center font-mono">#{p.dorsalMostFrequent}</td>
                        <td className="px-2 py-2 text-center">{p.partidosConvocado}</td>
                        <td className="px-2 py-2 text-center font-black">{p.partidosDisputados}</td>
                        <td className="px-2 py-2 text-center font-bold">{p.titularidades}</td>
                        <td className="px-2 py-2 text-center text-slate-400 print:text-slate-600">
                          {p.suplenciasTotales} ({p.suplenciasConParticipacion}/{p.suplenciasSinParticipacion})
                        </td>
                        <td className="px-2 py-2 text-center font-bold">{p.porcentajeParticipacion}%</td>
                        <td className="px-2 py-2 text-center font-bold">
                          {hasValidMin ? `${p.minutosTotales}'` : 'N/D'}
                        </td>
                        <td className="px-2 py-2 text-center">
                          {p.promedioMinutosPorPartido !== null ? `${p.promedioMinutosPorPartido}'` : 'N/D'}
                        </td>
                        <td className="px-2 py-2 text-center font-black text-emerald-400 print:text-emerald-800">
                          {p.goles}
                        </td>
                        <td className="px-2 py-2 text-center">
                          {p.tarjetasAmarillas} / {p.doblesAmarillas} / {p.tarjetasRojas}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        <NarrativeBlock items={individual.narrative} />
      </section>

      {/* =====================================================================
          G. ALINEACIONES Y SUSTITUCIONES
         ===================================================================== */}
      <section className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-7 shadow-xl space-y-6 print:bg-white print:text-slate-950 print:border-none print:shadow-none print:p-0 print:break-before-page">
        <PrintSectionHeader
          id="sec-g"
          code="G"
          title="Alineaciones y Sustituciones"
          subtitle="Núcleo de titulares, combinaciones repetidas y minutaje de entradas y salidas"
          quality={lineups.status}
        />

        {lineups.status === 'no_disponible' ? (
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-5 text-xs text-slate-300 print:bg-slate-50 print:border-slate-300 print:text-slate-800">
            No hay alineaciones individuales en caché para calcular frecuencias de titularidad ni combinaciones.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 print:grid-cols-2">
            {/* Most Used Starters & Combinations */}
            <div className="space-y-4">
              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-2.5 print:bg-white print:border-slate-300 print:break-inside-avoid">
                <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950 flex items-center gap-1.5">
                  <UserCheck className="w-3.5 h-3.5 text-emerald-400 print:text-emerald-800" />
                  <span>Frecuencia de Titularidades ({lineups.actasWithLineupCount} actas)</span>
                </h4>
                <div className="space-y-1.5">
                  {lineups.mostUsedStarters.slice(0, 11).map((item) => (
                    <div key={item.playerKey} className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-slate-200 print:text-slate-900 truncate">
                        {formatPlayerLabel(individual.playersByKey[item.playerKey], true)}
                      </span>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <div className="w-24 h-2 bg-slate-800 print:bg-slate-200 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-emerald-500 print:bg-slate-800"
                            style={{ width: `${Math.min(100, item.pctTitularidad)}%` }}
                          />
                        </div>
                        <span className="font-mono font-bold text-slate-300 print:text-slate-800 w-20 text-right">
                          {item.titularidades}/{lineups.actasWithLineupCount} ({item.pctTitularidad}%)
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-2.5 print:bg-white print:border-slate-300 print:break-inside-avoid">
                <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950 flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-blue-400 print:text-slate-800" />
                  <span>Parejas Más Frecuentes en el Once Inicial</span>
                </h4>
                <div className="space-y-1.5 text-xs">
                  {lineups.topStarterPairs.slice(0, 8).map((pair) => (
                    <div
                      key={`${pair.playerKeyA}_${pair.playerKeyB}`}
                      className="flex items-center justify-between gap-2 py-1 border-b border-slate-800/70 last:border-none print:border-slate-200"
                    >
                      <span className="font-semibold text-slate-200 print:text-slate-900 truncate">
                        {formatPlayerLabel(individual.playersByKey[pair.playerKeyA], true)} +{' '}
                        {formatPlayerLabel(individual.playersByKey[pair.playerKeyB], true)}
                      </span>
                      <span className="font-mono font-bold text-blue-300 print:text-slate-900 flex-shrink-0">
                        {pair.matchesTogether} ({pair.pctTogether}%)
                      </span>
                    </div>
                  ))}
                  {lineups.exactElevenRepeats[0] && lineups.exactElevenRepeats[0].count > 1 && (
                    <p className="text-[11px] text-emerald-300 print:text-emerald-800 pt-1 font-semibold">
                      Once exacto repetido {lineups.exactElevenRepeats[0].count} veces (J
                      {lineups.exactElevenRepeats[0].jornadas.join(', J')}).
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Player Entry & Exit Minute Profiles */}
            <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 print:bg-white print:border-slate-300 print:break-inside-avoid">
              <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950 flex items-center gap-1.5">
                <ArrowLeftRight className="w-3.5 h-3.5 text-purple-400 print:text-purple-800" />
                <span>Minutos Medios de Entrada y Salida por Jugador</span>
              </h4>
              {lineups.playerSubProfiles.length === 0 ? (
                <p className="text-xs text-slate-400 print:text-slate-600">
                  Sin minutos de entrada/salida registrados en las actas cacheadas.
                </p>
              ) : (
                <div className="overflow-x-auto border border-slate-800 rounded-xl print:border-slate-300">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-slate-900 text-slate-400 uppercase font-bold print:bg-slate-100 print:text-slate-700">
                      <tr>
                        <th className="px-2.5 py-1.5">Participante</th>
                        <th className="px-2 py-1.5 text-center">Sustituido</th>
                        <th className="px-2 py-1.5 text-center">Min Salida</th>
                        <th className="px-2 py-1.5 text-center">Entra Sup.</th>
                        <th className="px-2 py-1.5 text-center">Min Entrada</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800 print:divide-slate-200 text-slate-200 print:text-slate-900">
                      {lineups.playerSubProfiles.slice(0, 14).map((prof) => (
                        <tr key={prof.playerKey}>
                          <td className="px-2.5 py-1.5 font-bold">
                            {formatPlayerLabel(individual.playersByKey[prof.playerKey], true)}
                          </td>
                          <td className="px-2 py-1.5 text-center">{prof.vecesSustituida}</td>
                          <td className="px-2 py-1.5 text-center font-mono">
                            {prof.avgExitMinute !== null ? `${prof.avgExitMinute}'` : '—'}
                          </td>
                          <td className="px-2 py-1.5 text-center">{prof.suplenciasConParticipacion}</td>
                          <td className="px-2 py-1.5 text-center font-mono">
                            {prof.avgEntryMinute !== null ? `${prof.avgEntryMinute}'` : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        <NarrativeBlock items={lineups.narrative} />
      </section>

      {/* =====================================================================
          H. POSIBLE ALINEACIÓN TITULAR DEL PRÓXIMO PARTIDO
         ===================================================================== */}
      <ProbableLineupPitchSection
        prediction={probableLineup}
        showFullNamesActive={showFullNamesActive}
        onAssignPosition={handleAssignPlayerPosition}
      />

      {/* =====================================================================
          I. CONCLUSIONES Y DIAGNÓSTICO DEPORTIVO
         ===================================================================== */}
      <section className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-7 shadow-xl space-y-6 print:bg-white print:text-slate-950 print:border-none print:shadow-none print:p-0 print:break-before-page">
        <PrintSectionHeader
          id="sec-i"
          code="I"
          title="Conclusiones y Diagnóstico Deportivo"
          subtitle="Síntesis estadística automática respaldada por cifras oficiales sin inferencias tácticas no observables"
          quality={cover.overallQuality}
        />

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 print:grid-cols-2">
          {/* Strengths */}
          <div className="bg-slate-950/80 border border-emerald-500/25 rounded-2xl p-4 space-y-3 print:bg-emerald-50/40 print:border-emerald-300 print:break-inside-avoid">
            <h4 className="text-xs font-black uppercase tracking-wider text-emerald-400 print:text-emerald-900 flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4" />
              <span>Fortalezas Estadísticas</span>
            </h4>
            {conclusions.strengths.length === 0 ? (
              <p className="text-xs text-slate-400 print:text-slate-600">
                Sin fortalezas estadísticas destacadas bajo los umbrales de referencia actuales.
              </p>
            ) : (
              <ul className="space-y-2.5 text-xs">
                {conclusions.strengths.map((c, idx) => (
                  <li key={idx} className="space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <strong className="text-white print:text-slate-950">{c.title}</strong>
                      <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 print:bg-emerald-100 print:text-emerald-900 text-[10px] font-black">
                        {c.metricBadge}
                      </span>
                    </div>
                    <p className="text-slate-300 print:text-slate-700 leading-relaxed">{c.detail}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Weaknesses */}
          <div className="bg-slate-950/80 border border-rose-500/25 rounded-2xl p-4 space-y-3 print:bg-rose-50/40 print:border-rose-300 print:break-inside-avoid">
            <h4 className="text-xs font-black uppercase tracking-wider text-rose-400 print:text-rose-900 flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4" />
              <span>Debilidades Detectadas</span>
            </h4>
            {conclusions.weaknesses.length === 0 ? (
              <p className="text-xs text-slate-400 print:text-slate-600">
                Sin alertas negativas relevantes según los registros analizados.
              </p>
            ) : (
              <ul className="space-y-2.5 text-xs">
                {conclusions.weaknesses.map((c, idx) => (
                  <li key={idx} className="space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <strong className="text-white print:text-slate-950">{c.title}</strong>
                      <span className="px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 print:bg-rose-100 print:text-rose-900 text-[10px] font-black">
                        {c.metricBadge}
                      </span>
                    </div>
                    <p className="text-slate-300 print:text-slate-700 leading-relaxed">{c.detail}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Trends & Temporal */}
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4 space-y-3 print:bg-slate-50 print:border-slate-300 print:break-inside-avoid">
            <h4 className="text-xs font-black uppercase tracking-wider text-blue-400 print:text-slate-900 flex items-center gap-1.5">
              <TrendingUp className="w-4 h-4" />
              <span>Tendencias y Comportamiento Temporal</span>
            </h4>
            <ul className="space-y-2.5 text-xs">
              {[...conclusions.trends, ...conclusions.temporal].map((c, idx) => (
                <li key={idx} className="space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <strong className="text-white print:text-slate-950">{c.title}</strong>
                    <span className="px-2 py-0.5 rounded bg-blue-500/15 text-blue-300 print:bg-slate-200 print:text-slate-900 text-[10px] font-black">
                      {c.metricBadge}
                    </span>
                  </div>
                  <p className="text-slate-300 print:text-slate-700 leading-relaxed">{c.detail}</p>
                </li>
              ))}
              {conclusions.trends.length === 0 && conclusions.temporal.length === 0 && (
                <li className="text-slate-400 print:text-slate-600">
                  Muestra insuficiente de jornadas o eventos con minuto registrado.
                </li>
              )}
            </ul>
          </div>

          {/* Individual & Reliability */}
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4 space-y-3 print:bg-slate-50 print:border-slate-300 print:break-inside-avoid">
            <h4 className="text-xs font-black uppercase tracking-wider text-amber-400 print:text-slate-900 flex items-center gap-1.5">
              <Award className="w-4 h-4" />
              <span>Observaciones Individuales y Fiabilidad</span>
            </h4>
            <ul className="space-y-2 text-xs">
              {conclusions.individual.map((c, idx) => (
                <li key={`ind-${idx}`} className="space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <strong className="text-white print:text-slate-950">{c.title}</strong>
                    <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 print:bg-slate-200 print:text-slate-900 text-[10px] font-black">
                      {c.metricBadge}
                    </span>
                  </div>
                  <p className="text-slate-300 print:text-slate-700 leading-relaxed">{c.detail}</p>
                </li>
              ))}
              {conclusions.reliabilityNotes.map((note, idx) => (
                <li
                  key={`rel-${idx}`}
                  className="text-[11px] text-slate-400 print:text-slate-700 flex items-start gap-1.5"
                >
                  <Info className="w-3.5 h-3.5 flex-shrink-0 mt-0.5 text-cyan-400 print:text-slate-800" />
                  <span>{note}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        {/* Closing Document Print Footer */}
        <div className="hidden print:flex items-center justify-between pt-4 border-t border-slate-300 text-[10px] text-slate-600">
          <span>
            Fin del Informe Estadístico • {scope.teamName} • {scope.categoryName}
          </span>
          <span>Generado el {scope.generatedAtFormatted}</span>
        </div>
      </section>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
};
