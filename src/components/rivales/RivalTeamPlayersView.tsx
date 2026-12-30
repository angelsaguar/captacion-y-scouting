import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AggregatedPlayerSeasonStats,
  JornadaStretchFilter,
  JornadaStretchMode,
  PlayerSortField,
  TeamPlayerStatsCache,
} from '@/types/rffmPlayerStats';
import { TeamCompetitionConfig } from '@/types/competitions';
import { TeamCollectiveStats } from '@/types/rivals';
import { useAuthStore } from '@/store/useAuthStore';
import { resolveCompetitionMatchDuration } from '@/lib/matchDuration';
import {
  PLAYER_STATS_UPDATED_EVENT,
  SyncActaProgressState,
  aggregateTeamPlayerStats,
  createAutoSyncLifecycle,
  findMissingTeamMatches,
  getScopeParamsForTeam,
  getTeamMatchesWithCodacta,
  hydrateRffmPlayerStatsFromIndexedDb,
  isRffmPlayerStatsHydrated,
  isSeniorCompetitionCategory,
  isValidSelectableRivalTeam,
  loadTeamPlayerStatsCache,
  matchesPlayerSearchQuery,
  resolvePlayerVisibleIdentity,
  runWeeklyCompetitionSyncIfNeeded,
  sortAggregatedPlayers,
  syncTeamPlayerStatsOnDemand,
} from '@/lib/rffmPlayerStatsStore';
import {
  getPlayerAssignedPosition,
  hydratePlayerPositionsFromIndexedDb,
  loadScopedPlayerPositions,
  PLAYER_POSITIONS_UPDATED_EVENT,
  PlayerPositionCode,
  savePlayerPositionAsync,
} from '@/lib/playerPositionsStore';
import { Button } from '@/components/ui/button';
import { PlayerPositionSelect } from './PlayerPositionSelect';
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowUpDown,
  BarChart3,
  CalendarRange,
  CheckCircle2,
  ClipboardList,
  Clock,
  ExternalLink,
  Eye,
  EyeOff,
  GitCompare,
  Loader2,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { toast } from 'sonner';

interface RivalTeamPlayersViewProps {
  stats: TeamCollectiveStats[];
  competitionConfig: TeamCompetitionConfig;
  selectedClubTeam: string;
  selectedTeamId: string;
  onSelectTeamId: (teamId: string) => void;
  onOpenSyncModal?: () => void;
  onOpenCompetitionManager?: () => void;
}

const COMPARE_COLORS = ['#38bdf8', '#34d399', '#fbbf24', '#f472b6'];
const COMPARE_BG_CLASSES = ['bg-sky-400', 'bg-emerald-400', 'bg-amber-400', 'bg-pink-400'];

const SORT_LABELS: Record<PlayerSortField, string> = {
  minutos: 'Minutos totales',
  goles: 'Goles marcados',
  partidosDisputados: 'Partidos disputados',
  titularidades: 'Titularidades',
  tarjetas: 'Tarjetas',
  nombre: 'Nombre alfabético',
};

export const RivalTeamPlayersView: React.FC<RivalTeamPlayersViewProps> = ({
  stats,
  competitionConfig,
  selectedClubTeam,
  selectedTeamId,
  onSelectTeamId,
  onOpenSyncModal,
  onOpenCompetitionManager,
}) => {
  const { user } = useAuthStore();
  const canRevealAuthorizedNames = Boolean(
    user && (user.role === 'admin' || user.role === 'ADMIN' || user.allowedModules?.includes('estadisticas-rivales'))
  );

  const isSeniorDefaultCategory = useMemo(
    () => isSeniorCompetitionCategory(selectedClubTeam, competitionConfig.categoryName),
    [selectedClubTeam, competitionConfig.categoryName]
  );

  // Senior (Femenino / Masculino): nombres y apellidos completos por defecto para usuarios autorizados.
  // Juvenil A/B y categorías inferiores: iniciales + dorsal por defecto (protección de menores).
  const [showAuthorizedNames, setShowAuthorizedNames] = useState<boolean>(() =>
    Boolean(canRevealAuthorizedNames && isSeniorDefaultCategory)
  );
  useEffect(() => {
    if (!canRevealAuthorizedNames) {
      setShowAuthorizedNames(false);
      return;
    }
    setShowAuthorizedNames(isSeniorDefaultCategory);
  }, [canRevealAuthorizedNames, isSeniorDefaultCategory, selectedClubTeam, competitionConfig.competicionId]);

  const validStats = useMemo(
    () => stats.filter((s) => isValidSelectableRivalTeam(s.team)),
    [stats]
  );

  const activeTeamStats = useMemo(
    () => validStats.find((s) => s.team.id === selectedTeamId) || validStats[0],
    [validStats, selectedTeamId]
  );
  const activeTeam = activeTeamStats?.team;

  const duration = useMemo(
    () => resolveCompetitionMatchDuration(competitionConfig),
    [competitionConfig]
  );

  const scopeParams = useMemo(
    () => (activeTeam ? getScopeParamsForTeam(competitionConfig, activeTeam) : null),
    [competitionConfig, activeTeam]
  );

  const teamMatches = useMemo(
    () => (activeTeam ? getTeamMatchesWithCodacta(competitionConfig, activeTeam) : []),
    [competitionConfig, activeTeam]
  );

  const [cacheVersion, setCacheVersion] = useState(0);
  const [positionsVersion, setPositionsVersion] = useState(0);
  const [isStatsHydrated, setIsStatsHydrated] = useState<boolean>(() => isRffmPlayerStatsHydrated());
  useEffect(() => {
    let cancelled = false;
    const onUpdated = () => setCacheVersion((v) => v + 1);
    const onPositionsUpdated = () => setPositionsVersion((v) => v + 1);
    window.addEventListener(PLAYER_STATS_UPDATED_EVENT, onUpdated);
    window.addEventListener(PLAYER_POSITIONS_UPDATED_EVENT, onPositionsUpdated);
    void hydratePlayerPositionsFromIndexedDb().catch(() => {});
    void hydrateRffmPlayerStatsFromIndexedDb()
      .catch(() => ({ hydratedCount: 0, migratedCount: 0 }))
      .finally(() => {
        if (!cancelled) {
          setIsStatsHydrated(true);
          setCacheVersion((v) => v + 1);
        }
      });
    return () => {
      cancelled = true;
      window.removeEventListener(PLAYER_STATS_UPDATED_EVENT, onUpdated);
      window.removeEventListener(PLAYER_POSITIONS_UPDATED_EVENT, onPositionsUpdated);
    };
  }, []);

  const manualPositionsMap = useMemo(() => {
    if (!scopeParams) return {};
    return loadScopedPlayerPositions(scopeParams);
  }, [scopeParams, positionsVersion]);

  const handleAssignPlayerPosition = async (
    player: { codjugador?: string | null; playerKey?: string | null },
    nextPosition: PlayerPositionCode | null
  ): Promise<boolean> => {
    if (!scopeParams || !activeTeam) return false;
    const res = await savePlayerPositionAsync({
      scope: scopeParams,
      teamDisplayName: activeTeam.name,
      player,
      position: nextPosition,
    });
    if (res.saved) {
      setPositionsVersion((v) => v + 1);
    }
    return res.saved;
  };

  const teamCache: TeamPlayerStatsCache | null = useMemo(() => {
    if (!scopeParams || !activeTeam) return null;
    return loadTeamPlayerStatsCache(scopeParams, activeTeam.name, duration.totalMinutes);
  }, [scopeParams, activeTeam, duration.totalMinutes, cacheVersion]);

  const missingMatches = useMemo(() => {
    if (!teamCache) return [];
    return findMissingTeamMatches(teamCache, teamMatches, duration.totalMinutes, false);
  }, [teamCache, teamMatches, duration.totalMinutes]);

  interface SkippedActaItem {
    codacta: string;
    reason: string;
    jornada?: number;
    matchLabel?: string;
    actaUrl?: string;
  }

  const [isSyncingActas, setIsSyncingActas] = useState(false);
  const [syncProgress, setSyncProgress] = useState<SyncActaProgressState | null>(null);
  const [wasCancelled, setWasCancelled] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [skippedActas, setSkippedActas] = useState<SkippedActaItem[]>([]);
  const [isSyncingCalendar, setIsSyncingCalendar] = useState(false);
  const autoSyncLifecycleRef = useRef(createAutoSyncLifecycle());
  const syncAbortControllerRef = useRef<AbortController | null>(null);
  const isSyncingRef = useRef(false);
  const activeSyncIdRef = useRef(0);
  const currentScopeKeyRef = useRef<string>(teamCache?.scopeKey || '');
  const syncingScopeKeyRef = useRef<string>('');
  currentScopeKeyRef.current = teamCache?.scopeKey || '';

  // Filters & view state
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<PlayerSortField>('minutos');
  const [stretchMode, setStretchMode] = useState<JornadaStretchMode>('all');
  const [fromJornada, setFromJornada] = useState<number>(1);
  const [toJornada, setToJornada] = useState<number>(30);
  const [viewMode, setViewMode] = useState<'squad' | 'matchDetail' | 'compare'>('squad');
  const [selectedActaCodacta, setSelectedActaCodacta] = useState<string>('');
  const [selectedPlayerKey, setSelectedPlayerKey] = useState<string | null>(null);
  const [comparePlayerKeys, setComparePlayerKeys] = useState<string[]>([]);
  const [compareChartMetric, setCompareChartMetric] = useState<'minutos' | 'goles'>('minutos');

  // Reset selected player, compare list & abort active download cleanly when team or competition scope changes
  useEffect(() => {
    const nextScopeKey = teamCache?.scopeKey || '';
    activeSyncIdRef.current += 1;
    if (syncAbortControllerRef.current) {
      autoSyncLifecycleRef.current.abortOnScopeChange(nextScopeKey);
      syncAbortControllerRef.current.abort();
      syncAbortControllerRef.current = null;
    }
    syncingScopeKeyRef.current = '';
    isSyncingRef.current = false;
    setIsSyncingActas(false);
    setSelectedPlayerKey(null);
    setSelectedActaCodacta('');
    setComparePlayerKeys([]);
    setSyncError(null);
    setStorageWarning(null);
    setSyncProgress(null);
    setWasCancelled(false);
    setSkippedActas([]);
  }, [teamCache?.scopeKey]);

  useEffect(() => {
    return () => {
      activeSyncIdRef.current += 1;
      autoSyncLifecycleRef.current.abortOnUnmount();
      if (syncAbortControllerRef.current) {
        syncAbortControllerRef.current.abort();
        syncAbortControllerRef.current = null;
      }
      syncingScopeKeyRef.current = '';
      isSyncingRef.current = false;
    };
  }, []);

  const enrichSkippedActasWithMatches = (
    rawSkipped: Array<{ codacta: string; reason: string }>,
    matchesSnapshot: typeof teamMatches
  ): SkippedActaItem[] => {
    return rawSkipped.map((item) => {
      const m = matchesSnapshot.find((tm) => tm.codacta === item.codacta);
      return {
        codacta: item.codacta,
        reason: item.reason,
        jornada: m?.jornada,
        matchLabel: m ? `${m.local} vs ${m.visitante}` : undefined,
        actaUrl: m?.actaUrl || `https://www.rffm.es/acta-partido/${encodeURIComponent(item.codacta)}`,
      };
    });
  };

  const handleCancelSyncActas = () => {
    activeSyncIdRef.current += 1;
    autoSyncLifecycleRef.current.clearActiveAutoScope();
    if (syncAbortControllerRef.current) {
      syncAbortControllerRef.current.abort();
      syncAbortControllerRef.current = null;
    }
    syncingScopeKeyRef.current = '';
    isSyncingRef.current = false;
    setIsSyncingActas(false);
    setWasCancelled(true);
  };

  const handleSyncTeamActas = async (
    forceAll = false,
    silent = false,
    codactasFilter?: string[]
  ) => {
    if (!activeTeam || isSyncingRef.current) return;
    if (teamMatches.length === 0) {
      if (!silent) {
        toast.info('Este equipo no tiene actas oficiales vinculadas en el calendario sincronizado.');
      }
      return;
    }

    const syncToken = ++activeSyncIdRef.current;
    const targetScopeKey = teamCache?.scopeKey || '';
    const targetTeamMatches = teamMatches;
    const targetTeamShortName = activeTeam.shortName;
    if (!silent && targetScopeKey) {
      autoSyncLifecycleRef.current.markManualAttempt(targetScopeKey);
    }
    const isStillActive = () =>
      activeSyncIdRef.current === syncToken && currentScopeKeyRef.current === targetScopeKey;

    const controller = new AbortController();
    syncAbortControllerRef.current = controller;
    syncingScopeKeyRef.current = targetScopeKey;
    isSyncingRef.current = true;
    setIsSyncingActas(true);
    setSyncError(null);
    setWasCancelled(false);
    setSyncProgress(null);

    try {
      const result = await syncTeamPlayerStatsOnDemand({
        config: competitionConfig,
        team: activeTeam,
        forceAll,
        codactasFilter,
        signal: controller.signal,
        onProgress: (prog) => {
          if (isStillActive()) setSyncProgress(prog);
        },
      });
      if (!isStillActive()) return;

      setCacheVersion((v) => v + 1);
      setWasCancelled(result.cancelled);
      if (!result.persistedToLocalStorage) {
        setStorageWarning(
          result.storageWarning ||
            'Almacenamiento local del navegador lleno: los datos siguen disponibles en memoria en esta sesión, pero no persistirán al recargar.'
        );
      } else if (result.fetchedCount > 0 || result.alreadyCachedCount > 0) {
        setStorageWarning(null);
      }

      const enrichedSkipped = enrichSkippedActasWithMatches(
        result.skippedCodactas || [],
        targetTeamMatches
      );
      if (codactasFilter && codactasFilter.length > 0) {
        const retriedSet = new Set(codactasFilter);
        setSkippedActas((prev) => {
          const remaining = prev.filter((p) => !retriedSet.has(p.codacta) && !result.cache.actasByCodacta[p.codacta]);
          return [...remaining, ...enrichedSkipped];
        });
      } else {
        setSkippedActas(enrichedSkipped);
      }

      if (result.cancelled) {
        if (!silent) {
          toast.info(
            result.persistedToLocalStorage
              ? `Descarga cancelada: ${result.fetchedCount} acta(s) nuevas guardadas y ${result.pendingCount} pendiente(s).`
              : `Descarga cancelada: ${result.fetchedCount} acta(s) cargadas solo en memoria (sin persistencia local) y ${result.pendingCount} pendiente(s).`
          );
        }
      } else if (!silent) {
        if (result.fetchedCount > 0 && enrichedSkipped.length === 0 && result.pendingCount === 0) {
          if (result.persistedToLocalStorage) {
            toast.success(`Actas actualizadas para ${targetTeamShortName}: ${result.fetchedCount} procesadas.`);
          } else {
            toast.warning(
              `${targetTeamShortName}: ${result.fetchedCount} acta(s) cargadas en memoria para esta sesión (almacenamiento local lleno; no persistirán al recargar).`
            );
          }
        } else if (result.fetchedCount > 0 && (enrichedSkipped.length > 0 || result.pendingCount > 0)) {
          toast.warning(
            `${targetTeamShortName}: ${result.fetchedCount} acta(s) ${
              result.persistedToLocalStorage ? 'guardadas' : 'cargadas en memoria (sin persistencia local)'
            }, ${enrichedSkipped.length} fallidas y ${result.pendingCount} pendientes.`
          );
        } else if (enrichedSkipped.length > 0 || result.pendingCount > 0) {
          toast.warning(`${enrichedSkipped.length || result.pendingCount} acta(s) no pudieron descargarse. Revisa el detalle inferior.`);
        } else {
          toast.info(`Las ${result.alreadyCachedCount} actas de ${targetTeamShortName} ya estaban al día.`);
        }
      }
    } catch (err: any) {
      if (controller.signal.aborted || err?.name === 'AbortError' || !isStillActive()) {
        return;
      }
      const msg = err?.message || 'No se pudieron descargar las actas oficiales del equipo.';
      setSyncError(msg);
      if (!silent) toast.error(msg);
    } finally {
      if (syncAbortControllerRef.current === controller) {
        syncAbortControllerRef.current = null;
      }
      if (syncingScopeKeyRef.current === targetScopeKey && activeSyncIdRef.current === syncToken) {
        syncingScopeKeyRef.current = '';
        autoSyncLifecycleRef.current.clearActiveAutoScope(targetScopeKey);
        isSyncingRef.current = false;
      }
      if (isStillActive()) {
        setIsSyncingActas(false);
      }
    }
  };

  const handleRetrySkippedActas = () => {
    const retryIds = Array.from(
      new Set([
        ...skippedActas.map((s) => s.codacta),
        ...missingMatches.map((m) => m.codacta),
      ])
    ).filter(Boolean);
    if (retryIds.length === 0) return;
    void handleSyncTeamActas(false, false, retryIds);
  };

  // Carga bajo demanda automática al abrir un equipo que tenga codactas pendientes en caché (segura bajo React StrictMode)
  useEffect(() => {
    if (!isStatsHydrated || !teamCache || !activeTeam) return;
    return autoSyncLifecycleRef.current.schedule({
      scopeKey: teamCache.scopeKey,
      hasMissingMatches: teamMatches.length > 0 && missingMatches.length > 0,
      isSyncing: () => isSyncingRef.current,
      getCurrentScopeKey: () => currentScopeKeyRef.current,
      onStartAutoSync: () => {
        void handleSyncTeamActas(false, true);
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStatsHydrated, teamCache?.scopeKey, teamMatches.length, missingMatches.length]);

  const handleForceCalendarSync = async () => {
    setIsSyncingCalendar(true);
    try {
      const res = await runWeeklyCompetitionSyncIfNeeded({ force: true });
      if (res.updatedTeams > 0) {
        toast.success(`Competiciones actualizadas (${res.syncedGroups} grupos sincronizados).`);
      } else if (res.errors.length > 0) {
        toast.error(res.errors[0]);
      } else {
        toast.info('No hay calendarios RFFM configurados para actualizar.');
      }
    } finally {
      setIsSyncingCalendar(false);
    }
  };

  const stretchFilter: JornadaStretchFilter = useMemo(
    () => ({
      mode: stretchMode,
      fromJornada,
      toJornada,
    }),
    [stretchMode, fromJornada, toJornada]
  );

  const aggregated = useMemo(() => {
    if (!teamCache) {
      return {
        actasInStretch: [],
        players: [],
        completeMinutesMatchesCount: 0,
        incompleteMinutesMatchesCount: 0,
      };
    }
    return aggregateTeamPlayerStats({
      cache: teamCache,
      teamMatches,
      stretch: stretchFilter,
      matchDurationMinutes: duration.totalMinutes,
    });
  }, [teamCache, teamMatches, stretchFilter, duration.totalMinutes]);

  const allCachedJornadas = useMemo(() => {
    if (!teamCache) return [];
    return Array.from(new Set(Object.values(teamCache.actasByCodacta).map((a) => a.jornada))).sort(
      (a, b) => a - b
    );
  }, [teamCache]);

  useEffect(() => {
    if (allCachedJornadas.length > 0) {
      setFromJornada((prev) =>
        allCachedJornadas.includes(prev) ? prev : allCachedJornadas[0]
      );
      setToJornada((prev) =>
        allCachedJornadas.includes(prev)
          ? prev
          : allCachedJornadas[allCachedJornadas.length - 1]
      );
    }
  }, [allCachedJornadas]);

  const showFullNamesActive = Boolean(showAuthorizedNames && canRevealAuthorizedNames);

  const sortedAndFilteredPlayers = useMemo(() => {
    const sorted = sortAggregatedPlayers(aggregated.players, sortBy, {
      useFullNames: showFullNamesActive,
    });
    if (!searchQuery.trim()) return sorted;

    return sorted.filter((p) =>
      matchesPlayerSearchQuery(p, searchQuery, showFullNamesActive)
    );
  }, [aggregated.players, sortBy, searchQuery, showFullNamesActive]);

  const selectedPlayer: AggregatedPlayerSeasonStats | null = useMemo(() => {
    if (!selectedPlayerKey) return null;
    return aggregated.players.find((p) => p.playerKey === selectedPlayerKey) || null;
  }, [aggregated.players, selectedPlayerKey]);

  const comparedPlayers: AggregatedPlayerSeasonStats[] = useMemo(() => {
    return comparePlayerKeys
      .map((k) => aggregated.players.find((p) => p.playerKey === k))
      .filter((p): p is AggregatedPlayerSeasonStats => Boolean(p));
  }, [comparePlayerKeys, aggregated.players]);

  useEffect(() => {
    if (aggregated.actasInStretch.length === 0) {
      if (selectedActaCodacta) setSelectedActaCodacta('');
      return;
    }
    if (!aggregated.actasInStretch.some((a) => a.codacta === selectedActaCodacta)) {
      const latest = aggregated.actasInStretch[aggregated.actasInStretch.length - 1];
      setSelectedActaCodacta(latest.codacta);
    }
  }, [aggregated.actasInStretch, selectedActaCodacta]);

  const selectedActa = useMemo(() => {
    if (aggregated.actasInStretch.length === 0) return null;
    return (
      aggregated.actasInStretch.find((a) => a.codacta === selectedActaCodacta) ||
      aggregated.actasInStretch[aggregated.actasInStretch.length - 1]
    );
  }, [aggregated.actasInStretch, selectedActaCodacta]);

  const toggleComparePlayer = (playerKey: string) => {
    setComparePlayerKeys((prev) => {
      if (prev.includes(playerKey)) {
        return prev.filter((k) => k !== playerKey);
      }
      if (prev.length >= 4) {
        toast.info('Puedes comparar un máximo de 4 jugadoras simultáneamente.');
        return prev;
      }
      return [...prev, playerKey];
    });
  };

  const handleOpenCompareMode = () => {
    if (comparePlayerKeys.length < 2 && sortedAndFilteredPlayers.length >= 2) {
      const defaults = sortedAndFilteredPlayers.slice(0, 2).map((p) => p.playerKey);
      setComparePlayerKeys(defaults);
    }
    setViewMode('compare');
  };

  const getPlayerIdentity = (player: {
    authorizedName?: string | null;
    initials?: string | null;
    codjugador?: string | null;
    dorsal?: string | null;
    dorsalMostFrequent?: string | null;
  }) => resolvePlayerVisibleIdentity(player, showFullNamesActive);

  const getDisplayName = (player: {
    authorizedName?: string | null;
    initials?: string | null;
    codjugador?: string | null;
    dorsal?: string | null;
    dorsalMostFrequent?: string | null;
  }) => getPlayerIdentity(player).displayName;

  const playerChartData = useMemo(() => {
    if (!selectedPlayer) return [];
    return selectedPlayer.evolucionPorJornada.map((pt) => ({
      name: `J${pt.jornada}`,
      jornada: pt.jornada,
      rival: pt.rival,
      minutos: pt.minutosJugados !== null ? pt.minutosJugados : 0,
      minutosReales: pt.minutosJugados,
      goles: pt.goles,
      tarjetasAmarillas: pt.tarjetasAmarillas,
      tarjetasRojas: pt.tarjetasRojas + pt.doblesAmarillas,
      estado: pt.partidoDisputado
        ? pt.minutosJugados === null
          ? 'Participó (sin minutaje en acta)'
          : `${pt.minutosJugados}' jugados`
        : 'Convocada sin jugar',
    }));
  }, [selectedPlayer]);

  const compareChartData = useMemo(() => {
    if (comparedPlayers.length === 0) return [];
    const jornadas = Array.from(
      new Set<number>(
        aggregated.actasInStretch.map((a) => a.jornada)
      )
    ).sort((a, b) => a - b);

    return jornadas.map((j) => {
      const row: Record<string, string | number | null> = { name: `J${j}`, jornada: j };
      comparedPlayers.forEach((pl) => {
        const pt = pl.evolucionPorJornada.find((e) => e.jornada === j);
        const seriesKey = `#${pl.dorsalMostFrequent} ${getDisplayName(pl)}`;
        if (!pt) {
          row[seriesKey] = null;
        } else if (compareChartMetric === 'minutos') {
          row[seriesKey] = pt.minutosJugados;
        } else {
          row[seriesKey] = pt.goles;
        }
      });
      return row;
    });
  }, [comparedPlayers, aggregated.actasInStretch, compareChartMetric, showAuthorizedNames, canRevealAuthorizedNames]);

  if (!activeTeam) {
    return (
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-8 text-center text-slate-400">
        No hay equipos catalogados en la competición seleccionada.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Controls Card */}
      <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 shadow-xl space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800 pb-5">
          <div className="flex items-start gap-3">
            {activeTeam.crestUrl && (
              <div className="w-12 h-12 rounded-2xl bg-white p-1.5 flex-shrink-0 flex items-center justify-center border border-slate-700">
                <img
                  src={activeTeam.crestUrl}
                  alt={activeTeam.name}
                  className="max-h-full max-w-full object-contain"
                />
              </div>
            )}
            <div>
              <span className="text-[10px] font-black uppercase tracking-widest text-cyan-400">
                ESTADÍSTICAS INDIVIDUALES RFFM
              </span>
              <h3 className="text-lg sm:text-xl font-black text-white uppercase tracking-tight">
                Plantilla y Minutaje • {activeTeam.shortName}
              </h3>
              <p className="text-xs text-slate-400 mt-0.5 tabular-nums">
                {competitionConfig.categoryName} · Temp. {competitionConfig.temporada} · {duration.partsLabel} ({duration.totalMinutes} min oficiales) · {teamMatches.length} actas disponibles
              </p>
            </div>
          </div>

          {/* Actions toolbar */}
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={activeTeam.id}
              onChange={(e) => onSelectTeamId(e.target.value)}
              aria-label="Seleccionar equipo del grupo"
              className="h-10 text-xs font-bold bg-slate-950 border border-slate-700 text-white rounded-xl px-3 focus:outline-none focus:border-cyan-400 cursor-pointer"
            >
              {validStats.map((s) => (
                <option key={s.team.id} value={s.team.id}>
                  {s.pos}º {s.team.shortName} {s.team.isMyTeam ? '(Nuestro)' : ''}
                </option>
              ))}
            </select>

            <Button
              type="button"
              onClick={() => handleSyncTeamActas(false, false)}
              disabled={isSyncingActas || teamMatches.length === 0}
              size="sm"
              className="h-10 bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-black rounded-xl whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isSyncingActas ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
              )}
              <span>
                {isSyncingActas
                  ? syncProgress?.totalCount
                    ? `Descargando (${syncProgress.completedCount}/${syncProgress.totalCount})...`
                    : 'Descargando actas...'
                  : missingMatches.length > 0
                    ? `Cargar ${missingMatches.length} actas`
                    : 'Actualizar actas'}
              </span>
            </Button>

            {Object.keys(teamCache?.actasByCodacta || {}).length > 0 && (
              <Button
                type="button"
                onClick={() => handleSyncTeamActas(true, false)}
                disabled={isSyncingActas}
                variant="outline"
                size="sm"
                className="h-10 border-slate-700 hover:bg-slate-800 text-slate-300 text-xs font-bold rounded-xl whitespace-nowrap shrink-0 cursor-pointer"
                title="Volver a procesar todas las actas con la duración reglamentaria actual"
              >
                Re-analizar todas
              </Button>
            )}

            <Button
              type="button"
              onClick={handleForceCalendarSync}
              disabled={isSyncingCalendar}
              variant="outline"
              size="sm"
              className="h-10 border-slate-700 hover:bg-slate-800 text-slate-300 text-xs font-bold rounded-xl whitespace-nowrap shrink-0 cursor-pointer"
              title="Actualizar calendarios y resultados semanales RFFM"
            >
              {isSyncingCalendar ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
              ) : (
                <CalendarRange className="w-3.5 h-3.5 mr-1.5" />
              )}
              <span>Sync semanal</span>
            </Button>
          </div>
        </div>

        {/* Privacy / Category Exposure Strip */}
        <div
          className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl px-4 py-3 border ${
            !isSeniorDefaultCategory && showFullNamesActive
              ? 'bg-amber-950/30 border-amber-500/40'
              : 'bg-slate-950/80 border-slate-800'
          }`}
        >
          <div className="flex items-start gap-2.5 text-xs text-slate-300">
            <Shield
              className={`w-4 h-4 flex-shrink-0 mt-0.5 ${
                !isSeniorDefaultCategory && showFullNamesActive ? 'text-amber-400' : 'text-emerald-400'
              }`}
            />
            <div>
              <span
                className={`font-bold ${
                  !isSeniorDefaultCategory && showFullNamesActive ? 'text-amber-300' : 'text-emerald-300'
                }`}
              >
                {isSeniorDefaultCategory
                  ? showFullNamesActive
                    ? 'Categoría Senior: nombres y apellidos completos oficiales RFFM (acceso autorizado)'
                    : 'Modo compacto activo: iniciales y dorsal (puedes volver a nombres completos)'
                  : showFullNamesActive
                    ? 'Aviso de confidencialidad (menores / juvenil): nombres completos visibles bajo autorización'
                    : 'Protección de menores activa: iniciales y dorsal por defecto'}
              </span>
              <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                {isSeniorDefaultCategory
                  ? 'Identificación principal por código federativo RFFM (codjugador). Los nombres proceden exclusivamente de las actas oficiales RFFM y permanecen solo en el almacenamiento local del navegador.'
                  : 'Categoría juvenil o base con posibles menores de edad. La revelación nominal está restringida a personal autorizado del club, no se replica en la nube y debe usarse exclusivamente para análisis deportivo interno (RGPD/LOPDGDD/LOPIVI).'}
              </p>
            </div>
          </div>

          {canRevealAuthorizedNames && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowAuthorizedNames((v) => !v)}
              className={`h-9 text-xs font-bold rounded-xl whitespace-nowrap shrink-0 cursor-pointer ${
                showAuthorizedNames
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                  : 'border-slate-700 text-slate-200 hover:bg-slate-800'
              }`}
            >
              {showAuthorizedNames ? (
                <>
                  <EyeOff className="w-3.5 h-3.5 mr-1.5" />
                  <span>Ocultar a iniciales</span>
                </>
              ) : (
                <>
                  <Eye className="w-3.5 h-3.5 mr-1.5" />
                  <span>
                    {isSeniorDefaultCategory ? 'Mostrar nombres completos' : 'Revelar nombres (uso autorizado)'}
                  </span>
                </>
              )}
            </Button>
          )}
        </div>

        {/* Summary KPI bar + Filter controls */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-3.5">
            <span className="text-[10px] uppercase font-bold text-slate-500 block">
              Jugadoras Identificadas
            </span>
            <span className="text-xl font-black text-white mt-0.5 block">
              {aggregated.players.length}
            </span>
            <span className="text-[11px] text-slate-400">
              {aggregated.actasInStretch.length} actas en el tramo
            </span>
          </div>

          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-3.5">
            <span className="text-[10px] uppercase font-bold text-slate-500 block">
              Integridad de Minutos
            </span>
            <span className="text-xl font-black text-white mt-0.5 block">
              {aggregated.completeMinutesMatchesCount}/{aggregated.actasInStretch.length} actas
            </span>
            <span className="text-[11px] text-slate-400">
              {aggregated.incompleteMinutesMatchesCount > 0
                ? `${aggregated.incompleteMinutesMatchesCount} sin minutaje de cambios`
                : 'Minutaje completo verificado'}
            </span>
          </div>

          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-3.5">
            <span className="text-[10px] uppercase font-bold text-slate-500 block">
              Máxima Participación
            </span>
            {aggregated.players.length > 0 ? (
              (() => {
                const topMin = sortAggregatedPlayers(aggregated.players, 'minutos')[0];
                return (
                  <>
                    <span className="text-sm font-black text-cyan-300 mt-1 block truncate">
                      #{topMin.dorsalMostFrequent} {getDisplayName(topMin)}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {topMin.partidosConMinutosCompletos > 0
                        ? `${topMin.minutosTotales}' (${topMin.partidosDisputados} PJ)`
                        : `${topMin.partidosDisputados} PJ`}
                    </span>
                  </>
                );
              })()
            ) : (
              <span className="text-sm font-bold text-slate-500 mt-1 block">Sin datos</span>
            )}
          </div>

          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-3.5">
            <span className="text-[10px] uppercase font-bold text-slate-500 block">
              Máxima Goleadora
            </span>
            {aggregated.players.length > 0 ? (
              (() => {
                const topScorer = sortAggregatedPlayers(aggregated.players, 'goles')[0];
                return (
                  <>
                    <span className="text-sm font-black text-emerald-300 mt-1 block truncate">
                      #{topScorer.dorsalMostFrequent} {getDisplayName(topScorer)}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {topScorer.goles} goles · {topScorer.partidosDisputados} PJ
                    </span>
                  </>
                );
              })()
            ) : (
              <span className="text-sm font-bold text-slate-500 mt-1 block">Sin datos</span>
            )}
          </div>
        </div>

        {/* Filters, Search, Sort & Mode Tabs */}
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  showFullNamesActive
                    ? 'Buscar nombre, apellidos, dorsal o ID...'
                    : 'Buscar dorsal, iniciales o ID...'
                }
                className="h-9 pl-8 pr-3 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-500 w-60"
              />
            </div>

            {/* Sort */}
            <div className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-xl px-2.5 h-9">
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as PlayerSortField)}
                aria-label="Ordenar jugadoras por"
                className="bg-transparent text-xs font-bold text-slate-200 focus:outline-none cursor-pointer"
              >
                {(Object.keys(SORT_LABELS) as PlayerSortField[]).map((k) => (
                  <option key={k} value={k} className="bg-slate-950">
                    Orden: {SORT_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>

            {/* Stretch */}
            <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 rounded-xl p-1">
              {(['all', 'last5', 'range'] as JornadaStretchMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setStretchMode(mode)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    stretchMode === mode
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {mode === 'all' ? 'Toda la temporada' : mode === 'last5' ? 'Últimas 5 J.' : 'Tramo J.'}
                </button>
              ))}
            </div>

            {stretchMode === 'range' && (
              <div className="flex items-center gap-1.5 text-xs text-slate-300 bg-slate-950 border border-slate-800 rounded-xl px-2.5 h-9 tabular-nums">
                <span>J.</span>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={fromJornada}
                  onChange={(e) => setFromJornada(Math.max(1, Number(e.target.value) || 1))}
                  className="w-12 bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-center text-white"
                  aria-label="Desde jornada"
                />
                <span>a J.</span>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={toJornada}
                  onChange={(e) => setToJornada(Math.max(1, Number(e.target.value) || 1))}
                  className="w-12 bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-center text-white"
                  aria-label="Hasta jornada"
                />
              </div>
            )}
          </div>

          {/* Squad vs Match Detail vs Comparator switch */}
          <div className="flex flex-wrap items-center gap-1 bg-slate-950 border border-slate-800 rounded-xl p-1 self-start xl:self-auto">
            <button
              type="button"
              onClick={() => setViewMode('squad')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'squad'
                  ? 'bg-cyan-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>Plantilla ({sortedAndFilteredPlayers.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('matchDetail')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'matchDetail'
                  ? 'bg-cyan-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <ClipboardList className="w-3.5 h-3.5" />
              <span>Detalle por Acta ({aggregated.actasInStretch.length})</span>
            </button>
            <button
              type="button"
              onClick={handleOpenCompareMode}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'compare'
                  ? 'bg-cyan-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <GitCompare className="w-3.5 h-3.5" />
              <span>Comparar ({comparePlayerKeys.length}/4)</span>
            </button>
          </div>
        </div>
      </div>

      {/* Sync / Storage Warning / Missing Codactas / Incomplete Minutes Notices */}
      {storageWarning && (
        <div
          role="status"
          className="bg-amber-950/35 border border-amber-500/45 rounded-2xl p-4 flex items-start justify-between gap-3 text-xs text-amber-100"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
            <div>
              <strong className="block text-amber-300">
                Datos cargados solo en memoria (almacenamiento local lleno)
              </strong>
              <span className="text-amber-100/90">{storageWarning}</span>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setStorageWarning(null)}
            className="text-amber-300 hover:text-amber-100 hover:bg-amber-900/30 h-7 px-2 cursor-pointer"
            aria-label="Cerrar aviso de almacenamiento"
          >
            <X className="w-3.5 h-3.5" />
          </Button>
        </div>
      )}

      {syncError && (
        <div className="bg-rose-950/30 border border-rose-500/40 rounded-2xl p-4 flex items-start justify-between gap-3 text-xs text-rose-200">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0 mt-0.5" />
            <div>
              <strong className="block text-rose-300">Error al sincronizar actas oficiales</strong>
              <span>{syncError}</span>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => handleSyncTeamActas(false, false)}
            className="border-rose-500/40 text-rose-200 hover:bg-rose-900/40 text-xs h-8 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Reintentar
          </Button>
        </div>
      )}

      {skippedActas.length > 0 && (
        <div
          role="alert"
          className="bg-amber-950/35 border border-amber-500/45 rounded-2xl p-4 space-y-3 text-xs text-amber-100"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
              <div>
                <strong className="block text-amber-300">
                  {skippedActas.length} acta{skippedActas.length === 1 ? '' : 's'} pendiente{skippedActas.length === 1 ? '' : 's'} de descarga
                </strong>
                <span className="text-amber-200/80">
                  No se han descartado definitivamente; puedes reintentar su descarga sin perder las actas ya guardadas.
                </span>
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              disabled={isSyncingActas}
              onClick={handleRetrySkippedActas}
              className="bg-amber-600 hover:bg-amber-500 text-white text-xs font-black h-9 rounded-xl whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isSyncingActas ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
              )}
              <span>Reintentar actas omitidas</span>
            </Button>
          </div>
          <ul className="space-y-1.5 border-t border-amber-500/20 pt-2.5 tabular-nums">
            {skippedActas.map((sa) => (
              <li key={sa.codacta} className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-slate-950/60 px-3 py-1.5 rounded-xl border border-amber-500/20">
                <div className="min-w-0">
                  <span className="font-bold text-amber-200">
                    {sa.jornada ? `J.${sa.jornada} · ` : ''}Acta {sa.codacta}
                  </span>
                  {sa.matchLabel && (
                    <span className="text-slate-300 ml-1.5">({sa.matchLabel})</span>
                  )}
                  <span className="text-slate-400 block sm:inline sm:ml-2">— {sa.reason}</span>
                </div>
                {sa.actaUrl && (
                  <a
                    href={sa.actaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300 font-bold shrink-0"
                  >
                    <span>RFFM</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {!isSyncingActas && !syncError && skippedActas.length === 0 && missingMatches.length > 0 && teamCache && (autoSyncLifecycleRef.current.hasAttempted(teamCache.scopeKey) || wasCancelled) && (
        <div className="bg-amber-950/25 border border-amber-500/35 rounded-2xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-200">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
            <span>
              {wasCancelled ? 'Descarga cancelada. ' : ''}
              Quedan <strong>{missingMatches.length}</strong> acta{missingMatches.length === 1 ? '' : 's'} pendientes de descarga ({missingMatches.map((m) => `J.${m.jornada}`).join(', ')}). Las actas ya descargadas permanecen guardadas.
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => handleSyncTeamActas(false, false, missingMatches.map((m) => m.codacta))}
            className="border-amber-500/40 text-amber-200 hover:bg-amber-900/40 text-xs h-8 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Reintentar pendientes ({missingMatches.length})
          </Button>
        </div>
      )}

      {isSyncingActas && (
        <div className="bg-cyan-950/35 border border-cyan-500/35 rounded-2xl p-4 space-y-3 text-xs text-cyan-100">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <Loader2 className="w-4 h-4 text-cyan-400 animate-spin flex-shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="font-bold text-cyan-200">
                  {syncProgress && syncProgress.totalCount > 0
                    ? `Descargando acta ${syncProgress.currentIndex} de ${syncProgress.totalCount} · ${activeTeam.shortName}`
                    : `Iniciando descarga individual de actas para ${activeTeam.shortName}...`}
                </div>
                {syncProgress?.currentActa && (
                  <p className="text-[11px] text-slate-300 truncate mt-0.5 tabular-nums">
                    J.{syncProgress.currentActa.jornada} · Acta {syncProgress.currentActa.codacta} ({syncProgress.currentActa.local} vs {syncProgress.currentActa.visitante})
                  </p>
                )}
              </div>
            </div>

            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleCancelSyncActas}
              className="border-rose-500/45 bg-rose-950/30 hover:bg-rose-900/50 text-rose-200 text-xs font-bold h-8 rounded-xl whitespace-nowrap shrink-0 cursor-pointer"
            >
              <X className="w-3.5 h-3.5 mr-1" />
              <span>Cancelar descarga</span>
            </Button>
          </div>

          {syncProgress && syncProgress.totalCount > 0 && (
            <>
              <div className="w-full h-2 bg-slate-900 rounded-full overflow-hidden border border-slate-800">
                <div
                  className="h-full bg-cyan-500 transition-all duration-300"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round(((syncProgress.completedCount + syncProgress.failedCount) / syncProgress.totalCount) * 100)
                    )}%`,
                  }}
                />
              </div>

              <div className="flex flex-wrap items-center gap-3 text-[11px] tabular-nums">
                <span className="inline-flex items-center gap-1 text-emerald-300 font-bold">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{syncProgress.completedCount} descargadas</span>
                </span>
                <span className="text-slate-300 font-bold">
                  {syncProgress.pendingCount} pendientes
                </span>
                <span className={`font-bold ${syncProgress.failedCount > 0 ? 'text-amber-300' : 'text-slate-400'}`}>
                  {syncProgress.failedCount} fallidas
                </span>
                <span className="text-slate-400 ml-auto">
                  {Math.round(syncProgress.elapsedMs / 1000)} s transcurridos
                </span>
              </div>

              {syncProgress.lastError && (
                <div className="bg-amber-950/40 border border-amber-500/30 rounded-xl px-3 py-2 text-[11px] text-amber-200">
                  Último aviso: {syncProgress.lastError}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {teamMatches.length === 0 && !isSyncingActas && (
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-8 text-center space-y-4">
          <UserCheck className="w-10 h-10 text-slate-500 mx-auto" />
          <div className="max-w-lg mx-auto space-y-1.5">
            <h4 className="text-base font-black text-white">
              Sin actas oficiales vinculadas para {activeTeam.shortName}
            </h4>
            <p className="text-xs text-slate-400 leading-relaxed">
              Para calcular estadísticas individuales reales (titularidades, minutos, goles y tarjetas), sincroniza primero el calendario oficial de la RFFM de esta competición y categoría en <strong>Calendario & Rivales RFFM</strong>.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {onOpenCompetitionManager && (
              <Button
                type="button"
                onClick={onOpenCompetitionManager}
                className="bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-black rounded-xl h-10 cursor-pointer"
              >
                Configurar URL Calendario RFFM
              </Button>
            )}
            {onOpenSyncModal && (
              <Button
                type="button"
                variant="outline"
                onClick={onOpenSyncModal}
                className="border-slate-700 text-slate-200 hover:bg-slate-800 text-xs font-bold rounded-xl h-10 cursor-pointer"
              >
                Abrir Gestión de Actas
              </Button>
            )}
          </div>
        </div>
      )}

      {aggregated.incompleteMinutesMatchesCount > 0 && (
        <div className="bg-amber-950/20 border border-amber-500/30 rounded-2xl px-4 py-3 flex items-start gap-2.5 text-xs text-amber-200">
          <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
          <span>
            {aggregated.incompleteMinutesMatchesCount} de {aggregated.actasInStretch.length} actas oficiales no registran minuto exacto de sustituciones (ej. categoría infantil o acta sin cambios cronometrados). Los partidos, titularidades, goles y tarjetas sí son exactos; los minutos de esas actas figuran como <strong>N/D</strong> sin estimarse para no distorsionar los promedios.
          </span>
        </div>
      )}

      {/* VIEW MODE 1: SQUAD TABLE + INDIVIDUAL PROFILE */}
      {viewMode === 'squad' && teamMatches.length > 0 && (
        <div className="space-y-6">
          {/* Selected Player Individual Profile */}
          {selectedPlayer && (
            <div className="bg-slate-900 border border-cyan-500/40 rounded-3xl p-5 sm:p-6 shadow-2xl space-y-5">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div className="flex items-center gap-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-cyan-500/15 border border-cyan-500/40 flex items-center justify-center text-lg font-black text-cyan-300 tabular-nums">
                    #{selectedPlayer.dorsalMostFrequent}
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[10px] font-black uppercase tracking-widest text-cyan-400">
                        FICHA INDIVIDUAL · {activeTeam.shortName}
                      </span>
                      {selectedPlayer.esPortera && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                          Portería
                        </span>
                      )}
                      {selectedPlayer.identitySource === 'codjugador' ? (
                        <span className="text-[10px] font-mono text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 rounded">
                          ID RFFM {selectedPlayer.codjugador}
                        </span>
                      ) : (
                        <span className="text-[10px] font-mono text-amber-300 bg-amber-500/10 border border-amber-500/25 px-2 py-0.5 rounded">
                          Identificación auxiliar
                        </span>
                      )}
                    </div>
                    <h4 className="text-xl font-black text-white mt-0.5">
                      {getDisplayName(selectedPlayer)}
                    </h4>
                    {getPlayerIdentity(selectedPlayer).fallbackNotice && (
                      <span className="inline-block text-[10px] font-bold text-amber-300 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded mt-1">
                        {getPlayerIdentity(selectedPlayer).fallbackNotice}
                      </span>
                    )}
                    <p className="text-xs text-slate-400 tabular-nums mt-0.5">
                      Dorsal principal: #{selectedPlayer.dorsalMostFrequent} · Dorsales registrados: {selectedPlayer.dorsalesUsados.join(', ') || '—'} · Promedio calculado sobre {selectedPlayer.partidosConMinutosCompletos} actas completas
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => toggleComparePlayer(selectedPlayer.playerKey)}
                    className={`h-9 text-xs font-bold rounded-xl whitespace-nowrap shrink-0 cursor-pointer ${
                      comparePlayerKeys.includes(selectedPlayer.playerKey)
                        ? 'border-cyan-500 bg-cyan-500/15 text-cyan-300'
                        : 'border-slate-700 text-slate-200 hover:bg-slate-800'
                    }`}
                  >
                    <GitCompare className="w-3.5 h-3.5 mr-1.5" />
                    <span>
                      {comparePlayerKeys.includes(selectedPlayer.playerKey)
                        ? 'En comparativa'
                        : 'Añadir a comparativa'}
                    </span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setSelectedPlayerKey(null)}
                    className="h-9 border-slate-700 text-slate-300 hover:bg-slate-800 rounded-xl cursor-pointer"
                    aria-label="Cerrar ficha de jugadora"
                  >
                    <X className="w-4 h-4" />
                  </Button>
                </div>
              </div>

              {/* Player KPI Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 tabular-nums">
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <span className="text-[10px] uppercase font-bold text-slate-500 block">Disputados</span>
                  <span className="text-lg font-black text-white">{selectedPlayer.partidosDisputados}</span>
                  <span className="text-[10px] text-slate-400 block">de {selectedPlayer.partidosConvocado} conv.</span>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <span className="text-[10px] uppercase font-bold text-slate-500 block">Titular</span>
                  <span className="text-lg font-black text-emerald-400">{selectedPlayer.titularidades}</span>
                  <span className="text-[10px] text-slate-400 block">partidos de inicio</span>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <span className="text-[10px] uppercase font-bold text-slate-500 block">Suplente</span>
                  <span className="text-lg font-black text-sky-400">{selectedPlayer.suplenciasConParticipacion}</span>
                  <span className="text-[10px] text-slate-400 block">{selectedPlayer.suplenciasSinParticipacion} sin jugar</span>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <span className="text-[10px] uppercase font-bold text-slate-500 block">Minutos</span>
                  <span className="text-lg font-black text-white">
                    {selectedPlayer.partidosConMinutosCompletos > 0 ? `${selectedPlayer.minutosTotales}'` : 'N/D'}
                  </span>
                  <span className="text-[10px] text-slate-400 block">
                    {selectedPlayer.porcentajeMinutosDisponibles !== null
                      ? `${selectedPlayer.porcentajeMinutosDisponibles}% disponibles`
                      : 'Sin minutaje fiable'}
                  </span>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <span className="text-[10px] uppercase font-bold text-slate-500 block">Media Min/P</span>
                  <span className="text-lg font-black text-cyan-300">
                    {selectedPlayer.promedioMinutosPorPartido !== null
                      ? `${selectedPlayer.promedioMinutosPorPartido}'`
                      : 'N/D'}
                  </span>
                  <span className="text-[10px] text-slate-400 block">por partido jugado</span>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <span className="text-[10px] uppercase font-bold text-slate-500 block">% Part.</span>
                  <span className="text-lg font-black text-white">{selectedPlayer.porcentajeParticipacion}%</span>
                  <span className="text-[10px] text-slate-400 block">del tramo activo</span>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <span className="text-[10px] uppercase font-bold text-slate-500 block">Goles / Tarj.</span>
                  <span className="text-lg font-black text-emerald-400">{selectedPlayer.goles} G</span>
                  <span className="text-[10px] text-slate-400 block">
                    {selectedPlayer.tarjetasAmarillas} TA · {selectedPlayer.tarjetasRojas + selectedPlayer.doblesAmarillas} TR
                  </span>
                </div>
              </div>

              {/* Player Evolution Chart */}
              <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4">
                <div className="flex items-center justify-between mb-3">
                  <h5 className="text-xs font-black uppercase tracking-wider text-slate-200 flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-cyan-400" />
                    Evolución por Jornada · #{selectedPlayer.dorsalMostFrequent} {getDisplayName(selectedPlayer)}
                  </h5>
                  <span className="text-[11px] text-slate-400 tabular-nums">
                    Reglamento: {duration.totalMinutes} min/partido
                  </span>
                </div>
                <div className="h-60 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={playerChartData} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis dataKey="name" stroke="#64748b" fontSize={11} tickLine={false} />
                      <YAxis
                        yAxisId="left"
                        stroke="#64748b"
                        fontSize={11}
                        domain={[0, Math.max(duration.totalMinutes, 70)]}
                        tickLine={false}
                      />
                      <YAxis
                        yAxisId="right"
                        orientation="right"
                        stroke="#94a3b8"
                        fontSize={11}
                        allowDecimals={false}
                        tickLine={false}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0f172a',
                          borderColor: '#334155',
                          borderRadius: '12px',
                          fontSize: '12px',
                        }}
                        formatter={(value: any, name: any, props: any) => {
                          if (name === 'Minutos') {
                            const raw = props?.payload?.minutosReales;
                            return [raw === null || raw === undefined ? 'Sin minutaje en acta' : `${raw} min`, name];
                          }
                          return [value, name];
                        }}
                        labelFormatter={(label: any, payload: any) => {
                          const p = payload?.[0]?.payload;
                          return p ? `${label} · vs ${p.rival}` : String(label);
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: '11px' }} />
                      <Bar
                        yAxisId="left"
                        dataKey="minutos"
                        name="Minutos"
                        fill="#0284c7"
                        radius={[6, 6, 0, 0]}
                        maxBarSize={32}
                      />
                      <Line
                        yAxisId="right"
                        type="monotone"
                        dataKey="goles"
                        name="Goles"
                        stroke="#10b981"
                        strokeWidth={2.5}
                        dot={{ r: 4, fill: '#10b981' }}
                      />
                      <Line
                        yAxisId="right"
                        type="monotone"
                        dataKey="tarjetasAmarillas"
                        name="T. Amarillas"
                        stroke="#f59e0b"
                        strokeWidth={2}
                        dot={{ r: 3.5, fill: '#f59e0b' }}
                      />
                      <Line
                        yAxisId="right"
                        type="monotone"
                        dataKey="tarjetasRojas"
                        name="T. Rojas"
                        stroke="#f43f5e"
                        strokeWidth={2}
                        dot={{ r: 3.5, fill: '#f43f5e' }}
                      />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Match-by-match table */}
              <div className="overflow-x-auto border border-slate-800 rounded-2xl">
                <table className="w-full text-left border-collapse text-xs tabular-nums">
                  <thead>
                    <tr className="bg-slate-950 text-slate-400 uppercase text-[10px] font-black border-b border-slate-800">
                      <th className="py-2.5 px-3">Jornada</th>
                      <th className="py-2.5 px-3">Rival</th>
                      <th className="py-2.5 px-3 text-center">Res.</th>
                      <th className="py-2.5 px-3">Rol</th>
                      <th className="py-2.5 px-3">Entrada / Salida</th>
                      <th className="py-2.5 px-3 text-right">Minutos</th>
                      <th className="py-2.5 px-3 text-center">G</th>
                      <th className="py-2.5 px-3 text-center">TA</th>
                      <th className="py-2.5 px-3 text-center">TR</th>
                      <th className="py-2.5 px-3 text-right">Acta</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {selectedPlayer.evolucionPorJornada.map((pt) => (
                      <tr key={pt.codacta} className="hover:bg-slate-800/30">
                        <td className="py-2.5 px-3 font-bold text-white whitespace-nowrap">
                          J.{pt.jornada}
                          <span className="block text-[10px] font-normal text-slate-500">{pt.fecha || '—'}</span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-200 max-w-[200px] truncate">
                          <span className="text-slate-500 mr-1">{pt.esLocal ? 'vs' : '@'}</span>
                          {pt.rival}
                        </td>
                        <td className="py-2.5 px-3 text-center font-bold text-slate-200">{pt.resultado}</td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {pt.titular ? (
                            <span className="text-emerald-300 font-bold">Titular</span>
                          ) : pt.partidoDisputado ? (
                            <span className="text-sky-300 font-bold">Suplente</span>
                          ) : (
                            <span className="text-slate-500">Conv. sin jugar</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-slate-400 whitespace-nowrap">
                          {pt.integrityStatus === 'completo'
                            ? pt.partidoDisputado
                              ? `${pt.minutoEntrada ?? 0}' → ${pt.minutoSalida ?? duration.totalMinutes}'`
                              : 'Banquillo'
                            : 'Sin hora de cambio'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-black">
                          {pt.minutosJugados !== null ? (
                            <span className="text-white">{pt.minutosJugados}'</span>
                          ) : (
                            <span className="text-amber-300 font-bold" title={pt.integrityReason || 'Acta sin minutaje de cambios'}>
                              N/D
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-center font-bold text-emerald-400">
                          {pt.goles > 0 ? pt.goles : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-center font-bold text-amber-300">
                          {pt.tarjetasAmarillas > 0 ? pt.tarjetasAmarillas : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-center font-bold text-rose-400">
                          {pt.tarjetasRojas + pt.doblesAmarillas > 0 ? pt.tarjetasRojas + pt.doblesAmarillas : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <a
                            href={pt.actaUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300 font-bold"
                          >
                            <span>RFFM</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Squad Table */}
          <div className="bg-slate-900 border border-slate-800 rounded-3xl overflow-hidden shadow-xl">
            <div className="px-5 py-4 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h4 className="text-sm font-black text-white uppercase tracking-wider">
                Listado Individual de Jugadoras ({sortedAndFilteredPlayers.length})
              </h4>
              <span className="text-[11px] text-slate-400">
                Pulsa sobre una jugadora para abrir su ficha estadística y evolución por jornada
              </span>
            </div>

            {sortedAndFilteredPlayers.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                {aggregated.players.length === 0
                  ? 'Todavía no hay datos extraídos de actas para este equipo. Pulsa "Cargar actas".'
                  : 'Ninguna jugadora coincide con los filtros de búsqueda o tramo actuales.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs tabular-nums">
                  <thead>
                    <tr className="bg-slate-950/90 text-slate-400 uppercase text-[10px] font-black border-b border-slate-800">
                      <th className="py-3 px-3 text-center w-10">Comp.</th>
                      <th className="py-3 px-3 w-16">Dorsal</th>
                      <th className="py-3 px-3">Jugadora</th>
                      <th className="py-3 px-3">POSICIÓN</th>
                      <th className="py-3 px-3 text-center" title="Partidos convocada">Conv.</th>
                      <th className="py-3 px-3 text-center" title="Partidos disputados">PJ</th>
                      <th className="py-3 px-3 text-center" title="Titularidades">Tit.</th>
                      <th className="py-3 px-3 text-center" title="Suplencias jugadas / totales">Sup.</th>
                      <th className="py-3 px-3 text-right">Minutos</th>
                      <th className="py-3 px-3 text-right">Media/P</th>
                      <th className="py-3 px-3 text-right">% Part.</th>
                      <th className="py-3 px-3 text-center">Goles</th>
                      <th className="py-3 px-3 text-center">TA</th>
                      <th className="py-3 px-3 text-center">TR</th>
                      <th className="py-3 px-3 text-center">Minutaje</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {sortedAndFilteredPlayers.map((player) => {
                      const isSelected = selectedPlayerKey === player.playerKey;
                      const isInCompare = comparePlayerKeys.includes(player.playerKey);
                      const assignedPos = getPlayerAssignedPosition(manualPositionsMap, {
                        codjugador: player.codjugador,
                        playerKey: player.playerKey,
                      });
                      const identity = getPlayerIdentity(player);
                      return (
                        <tr
                          key={player.playerKey}
                          onClick={() => setSelectedPlayerKey(player.playerKey)}
                          className={`cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-cyan-950/40'
                              : 'hover:bg-slate-800/40'
                          }`}
                        >
                          <td
                            className="py-3 px-3 text-center"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleComparePlayer(player.playerKey);
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={isInCompare}
                              onChange={() => {}}
                              aria-label={`Comparar jugadora dorsal ${player.dorsalMostFrequent}`}
                              className="rounded border-slate-600 bg-slate-950 text-cyan-500 focus:ring-0 cursor-pointer"
                            />
                          </td>
                          <td className="py-3 px-3 font-black text-cyan-300 whitespace-nowrap">
                            #{player.dorsalMostFrequent}
                          </td>
                          <td className="py-3 px-3">
                            <>
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-bold text-white">
                                  {identity.displayName}
                                </span>
                                {player.esPortera && (
                                  <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                    POR
                                  </span>
                                )}
                                {identity.fallbackNotice && (
                                  <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/25">
                                    {identity.fallbackNotice}
                                  </span>
                                )}
                              </div>
                              <span className="text-[10px] text-slate-500 font-mono block">
                                {player.identitySource === 'codjugador'
                                  ? `RFFM ${player.codjugador}`
                                  : 'Identificación auxiliar (sin codjugador)'}
                              </span>
                            </>
                          </td>
                          <td
                            className="py-3 px-3 whitespace-nowrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <PlayerPositionSelect
                              compact
                              value={assignedPos}
                              playerLabel={identity.displayName}
                              onChange={(nextPos) =>
                                handleAssignPlayerPosition(
                                  { codjugador: player.codjugador, playerKey: player.playerKey },
                                  nextPos
                                )
                              }
                            />
                          </td>
                          <td className="py-3 px-3 text-center text-slate-400">
                            {player.partidosConvocado}
                          </td>
                          <td className="py-3 px-3 text-center font-black text-white">
                            {player.partidosDisputados}
                          </td>
                          <td className="py-3 px-3 text-center text-emerald-300 font-bold">
                            {player.titularidades}
                          </td>
                          <td className="py-3 px-3 text-center text-sky-300">
                            {player.suplenciasConParticipacion}/{player.suplenciasTotales}
                          </td>
                          <td className="py-3 px-3 text-right font-black text-white">
                            {player.partidosConMinutosCompletos > 0 ? `${player.minutosTotales}'` : 'N/D'}
                          </td>
                          <td className="py-3 px-3 text-right text-slate-300">
                            {player.promedioMinutosPorPartido !== null
                              ? `${player.promedioMinutosPorPartido}'`
                              : 'N/D'}
                          </td>
                          <td className="py-3 px-3 text-right font-bold text-slate-200">
                            {player.porcentajeParticipacion}%
                          </td>
                          <td className="py-3 px-3 text-center font-black text-emerald-400">
                            {player.goles}
                          </td>
                          <td className="py-3 px-3 text-center font-bold text-amber-300">
                            {player.tarjetasAmarillas}
                          </td>
                          <td className="py-3 px-3 text-center font-bold text-rose-400">
                            {player.tarjetasRojas + player.doblesAmarillas}
                          </td>
                          <td className="py-3 px-3 text-center">
                            {player.partidosConMinutosIncompletos === 0 ? (
                              <span
                                className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-400"
                                title="Todas las actas de esta jugadora tienen minutaje completo"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>OK</span>
                              </span>
                            ) : (
                              <span
                                className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-300"
                                title={`${player.partidosConMinutosIncompletos} acta(s) sin minutaje completo`}
                              >
                                <Clock className="w-3.5 h-3.5" />
                                <span>{player.partidosConMinutosCompletos}/{player.partidosConvocado}</span>
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* VIEW MODE 2: CACHED MATCH / ACTA DETAIL */}
      {viewMode === 'matchDetail' && teamMatches.length > 0 && (
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 shadow-xl space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800 pb-4">
            <div>
              <span className="text-[10px] font-black uppercase tracking-widest text-cyan-400">
                DETALLE DE PARTIDO Y ACTA CACHEADA · {activeTeam.shortName}
              </span>
              <h4 className="text-base sm:text-lg font-black text-white uppercase tracking-tight mt-0.5">
                Alineaciones, Cambios, Goles y Tarjetas por Jornada
              </h4>
              <p className="text-xs text-slate-400 mt-0.5">
                Lectura exclusiva de las {aggregated.actasInStretch.length} actas guardadas en caché local (sin nuevas peticiones a RFFM).
              </p>
            </div>

            {aggregated.actasInStretch.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={selectedActa?.codacta || ''}
                  onChange={(e) => setSelectedActaCodacta(e.target.value)}
                  aria-label="Seleccionar jornada o acta"
                  className="h-10 text-xs font-bold bg-slate-950 border border-slate-700 text-white rounded-xl px-3 focus:outline-none focus:border-cyan-400 cursor-pointer max-w-full"
                >
                  {aggregated.actasInStretch.map((acta) => (
                    <option key={acta.codacta} value={acta.codacta}>
                      J.{acta.jornada} ({acta.fecha || 'S/F'}) · {acta.local} {acta.golesLocal ?? '–'}-{acta.golesVisitante ?? '–'} {acta.visitante}
                    </option>
                  ))}
                </select>
                {selectedActa?.actaUrl && (
                  <a
                    href={selectedActa.actaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-xl bg-cyan-600/20 hover:bg-cyan-600/30 border border-cyan-500/40 text-cyan-300 text-xs font-black whitespace-nowrap shrink-0"
                  >
                    <span>Acta oficial RFFM</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            )}
          </div>

          {!selectedActa ? (
            <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-400">
              No hay actas descargadas en caché para el tramo seleccionado. Pulsa &quot;Cargar actas&quot; arriba para descargar las actas disponibles.
            </div>
          ) : (() => {
            const starters = selectedActa.players.filter((p) => p.titular);
            const subsList = selectedActa.players.filter((p) => !p.titular);
            const scorers = selectedActa.players.filter((p) => p.goles > 0);
            const carded = selectedActa.players.filter(
              (p) => p.tarjetasAmarillas > 0 || p.doblesAmarillas > 0 || p.tarjetasRojas > 0
            );
            const creditedTeamGoals = scorers.reduce((sum, p) => sum + p.goles, 0);

            // Reconstruct exact chronological timeline strictly from cached intervals & substitution minutes
            type TimelineEvent = {
              minute: number;
              sortOrder: number;
              kind: 'kickoff' | 'sub' | 'expulsion' | 'fulltime';
              title: string;
              detail: string;
            };
            const timeline: TimelineEvent[] = [
              {
                minute: 0,
                sortOrder: 0,
                kind: 'kickoff',
                title: 'Inicio del partido',
                detail: `${starters.length} titulares en el once inicial de ${selectedActa.targetTeamNameInActa || activeTeam.shortName}.`,
              },
            ];

            const eventMinutes = new Set<number>();
            for (const p of selectedActa.players) {
              for (const iv of p.intervals || []) {
                if (iv.inMinute > 0 && iv.inMinute < selectedActa.matchDurationMinutes) eventMinutes.add(iv.inMinute);
                if (iv.outMinute > 0 && iv.outMinute < selectedActa.matchDurationMinutes) eventMinutes.add(iv.outMinute);
              }
              if (p.minutoEntrada !== null && p.minutoEntrada > 0 && p.minutoEntrada < selectedActa.matchDurationMinutes) {
                eventMinutes.add(p.minutoEntrada);
              }
              if (p.minutoSalida !== null && p.minutoSalida > 0 && p.minutoSalida < selectedActa.matchDurationMinutes) {
                eventMinutes.add(p.minutoSalida);
              }
            }

            const sortedMinutes = Array.from(eventMinutes).sort((a, b) => a - b);
            for (const min of sortedMinutes) {
              const entering = selectedActa.players.filter(
                (p) => p.minutoEntrada === min || (p.intervals || []).some((iv) => iv.inMinute === min && min > 0)
              );
              const exiting = selectedActa.players.filter(
                (p) => p.minutoSalida === min || (p.intervals || []).some((iv) => iv.outMinute === min && min < selectedActa.matchDurationMinutes)
              );

              const expelledAtMin = exiting.filter((p) => p.tarjetasRojas > 0 || p.doblesAmarillas > 0);
              const normalExiting = exiting.filter((p) => !expelledAtMin.includes(p));

              const pairsCount = Math.max(entering.length, normalExiting.length);
              for (let idx = 0; idx < pairsCount; idx++) {
                const plIn = entering[idx];
                const plOut = normalExiting[idx];
                const inText = plIn ? `#${plIn.dorsal || '—'} ${getDisplayName(plIn)}` : '';
                const outText = plOut ? `#${plOut.dorsal || '—'} ${getDisplayName(plOut)}` : '';
                timeline.push({
                  minute: min,
                  sortOrder: 1,
                  kind: 'sub',
                  title: 'Sustitución',
                  detail:
                    plIn && plOut
                      ? `Entra ${inText} por ${outText}`
                      : plIn
                        ? `Entra ${inText}`
                        : `Sale ${outText}`,
                });
              }

              for (const expPl of expelledAtMin) {
                timeline.push({
                  minute: min,
                  sortOrder: 2,
                  kind: 'expulsion',
                  title: expPl.doblesAmarillas > 0 ? 'Expulsión (Doble amarilla)' : 'Expulsión (Roja directa)',
                  detail: `#${expPl.dorsal || '—'} ${getDisplayName(expPl)} abandona el campo en el minuto ${min}'`,
                });
              }
            }

            timeline.push({
              minute: selectedActa.matchDurationMinutes,
              sortOrder: 3,
              kind: 'fulltime',
              title: 'Final del encuentro',
              detail: `Marcador final: ${selectedActa.local} ${selectedActa.golesLocal ?? '–'} - ${selectedActa.golesVisitante ?? '–'} ${selectedActa.visitante}`,
            });

            const renderLineupRows = (list: typeof selectedActa.players, isBench = false) =>
              list.map((p) => {
                const idInfo = getPlayerIdentity(p);
                const isClickable = aggregated.players.some((ag) => ag.playerKey === p.playerKey);
                return (
                  <tr
                    key={p.playerKey}
                    onClick={() => {
                      if (isClickable) {
                        setSelectedPlayerKey(p.playerKey);
                        setViewMode('squad');
                      }
                    }}
                    className={isClickable ? 'hover:bg-slate-800/40 cursor-pointer' : ''}
                    title={isClickable ? 'Abrir ficha individual de la jugadora' : undefined}
                  >
                    <td className="py-2.5 px-3 font-black text-cyan-300 whitespace-nowrap">
                      #{p.dorsal || '—'}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-bold text-white">{idInfo.displayName}</span>
                        {p.esPortera && (
                          <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                            POR
                          </span>
                        )}
                        {p.esCapitana && (
                          <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                            CAP
                          </span>
                        )}
                        {idInfo.fallbackNotice && (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/25">
                            {idInfo.fallbackNotice}
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] text-slate-500 font-mono block">
                        {p.codjugador ? `RFFM ${p.codjugador}` : 'Sin codjugador'}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap text-slate-300">
                      {isBench
                        ? p.partidoDisputado
                          ? p.minutoEntrada !== null
                            ? `Entró ${p.minutoEntrada}'`
                            : 'Jugó (sin min.)'
                          : 'Banquillo'
                        : "Titular (0')"}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap text-slate-400">
                      {!p.partidoDisputado
                        ? '—'
                        : p.integrityStatus === 'completo'
                          ? `${p.minutoSalida ?? selectedActa.matchDurationMinutes}'`
                          : 'N/D'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-black text-white">
                      {p.minutosJugados !== null ? `${p.minutosJugados}'` : 'N/D'}
                    </td>
                    <td className="py-2.5 px-3 text-center font-bold text-emerald-400">
                      {p.goles > 0 ? p.goles : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-center font-bold text-amber-300">
                      {p.tarjetasAmarillas > 0 ? p.tarjetasAmarillas : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-center font-bold text-rose-400">
                      {p.tarjetasRojas + p.doblesAmarillas > 0 ? p.tarjetasRojas + p.doblesAmarillas : '—'}
                    </td>
                  </tr>
                );
              });

            return (
              <div className="space-y-5">
                {/* Match Summary Card */}
                <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4 tabular-nums">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                      <span className="font-black text-cyan-300">Jornada {selectedActa.jornada}</span>
                      <span>·</span>
                      <span>{selectedActa.fecha || 'Fecha N/D'}</span>
                      <span>·</span>
                      <span>Acta {selectedActa.codacta}</span>
                      <span>·</span>
                      <span className={selectedActa.actaCerrada ? 'text-emerald-400 font-bold' : 'text-amber-300 font-bold'}>
                        {selectedActa.actaCerrada ? 'Acta cerrada' : 'Acta pendiente de cierre'}
                      </span>
                    </div>
                    <h5 className="text-base sm:text-lg font-black text-white mt-1">
                      {selectedActa.local}{' '}
                      <span className="text-cyan-300 mx-1.5">
                        {selectedActa.golesLocal ?? '–'} - {selectedActa.golesVisitante ?? '–'}
                      </span>{' '}
                      {selectedActa.visitante}
                    </h5>
                  </div>
                  <div className="flex flex-wrap gap-2 text-[11px]">
                    <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 font-bold">
                      {starters.length} Titulares · {subsList.length} Suplentes
                    </span>
                    <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 font-bold">
                      {selectedActa.substitutionsRecordedCount} sustituciones
                    </span>
                    <span
                      className={`px-2.5 py-1 rounded-lg border font-bold ${
                        selectedActa.teamIntegrityStatus === 'completo'
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                          : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                      }`}
                    >
                      {selectedActa.teamIntegrityStatus === 'completo'
                        ? `Minutaje completo (${selectedActa.matchDurationMinutes}')`
                        : selectedActa.teamIntegrityReason || 'Sin minutaje exacto de cambios'}
                    </span>
                  </div>
                </div>

                {/* Goals & Cards Summary */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-2">
                    <h5 className="text-xs font-black uppercase tracking-wider text-emerald-300">
                      Goles y Autorías ({selectedActa.golesEquipo ?? creditedTeamGoals} del equipo)
                    </h5>
                    {scorers.length === 0 ? (
                      <p className="text-xs text-slate-400">
                        Sin goles individuales acreditados a jugadoras del equipo en este acta.
                      </p>
                    ) : (
                      <ul className="space-y-1.5 text-xs tabular-nums">
                        {scorers.map((p) => (
                          <li key={p.playerKey} className="flex items-center justify-between bg-slate-900/70 px-3 py-1.5 rounded-xl border border-slate-800">
                            <span className="font-bold text-white">
                              <span className="text-cyan-300 mr-1.5">#{p.dorsal || '—'}</span>
                              {getDisplayName(p)}
                            </span>
                            <span className="font-black text-emerald-400">
                              {p.goles} {p.goles === 1 ? 'gol' : 'goles'}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {selectedActa.golesEquipo !== null && selectedActa.golesEquipo > creditedTeamGoals && (
                      <p className="text-[11px] text-amber-300/90 pt-1">
                        Nota: {selectedActa.golesEquipo - creditedTeamGoals} gol(es) del marcador del equipo corresponden a propia puerta del rival o no constan con autoría individual en el acta.
                      </p>
                    )}
                  </div>

                  <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-2">
                    <h5 className="text-xs font-black uppercase tracking-wider text-amber-300">
                      Tarjetas del Equipo ({carded.length} sancionadas)
                    </h5>
                    {carded.length === 0 ? (
                      <p className="text-xs text-slate-400">
                        Sin tarjetas registradas a jugadoras del equipo en este partido.
                      </p>
                    ) : (
                      <ul className="space-y-1.5 text-xs tabular-nums">
                        {carded.map((p) => (
                          <li key={p.playerKey} className="flex items-center justify-between bg-slate-900/70 px-3 py-1.5 rounded-xl border border-slate-800">
                            <span className="font-bold text-white">
                              <span className="text-cyan-300 mr-1.5">#{p.dorsal || '—'}</span>
                              {getDisplayName(p)}
                            </span>
                            <span className="flex items-center gap-2 font-bold">
                              {p.tarjetasAmarillas > 0 && (
                                <span className="text-amber-300">{p.tarjetasAmarillas} TA</span>
                              )}
                              {p.doblesAmarillas > 0 && (
                                <span className="text-rose-400">{p.doblesAmarillas} 2ªA</span>
                              )}
                              {p.tarjetasRojas > 0 && (
                                <span className="text-rose-400">{p.tarjetasRojas} TR</span>
                              )}
                              {p.minutoSalida !== null && (p.tarjetasRojas > 0 || p.doblesAmarillas > 0) && (
                                <span className="text-[10px] text-slate-400">(min. {p.minutoSalida}')</span>
                              )}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                {/* Starters & Substitutes Tables */}
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                  <div className="border border-slate-800 rounded-2xl overflow-hidden bg-slate-950/50">
                    <div className="px-4 py-3 border-b border-slate-800 bg-slate-950 flex items-center justify-between">
                      <h5 className="text-xs font-black uppercase tracking-wider text-emerald-300">
                        Alineación Titular ({starters.length})
                      </h5>
                      <span className="text-[10px] text-slate-400">Pulsa una fila para abrir ficha</span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs tabular-nums">
                        <thead>
                          <tr className="bg-slate-950/90 text-slate-400 uppercase text-[10px] font-black border-b border-slate-800">
                            <th className="py-2 px-3">Dor.</th>
                            <th className="py-2 px-3">Jugadora</th>
                            <th className="py-2 px-3">Entrada</th>
                            <th className="py-2 px-3">Salida</th>
                            <th className="py-2 px-3 text-right">Min.</th>
                            <th className="py-2 px-3 text-center">G</th>
                            <th className="py-2 px-3 text-center">TA</th>
                            <th className="py-2 px-3 text-center">TR</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {renderLineupRows(starters, false)}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className="border border-slate-800 rounded-2xl overflow-hidden bg-slate-950/50">
                    <div className="px-4 py-3 border-b border-slate-800 bg-slate-950 flex items-center justify-between">
                      <h5 className="text-xs font-black uppercase tracking-wider text-sky-300">
                        Suplentes ({subsList.length})
                      </h5>
                      <span className="text-[10px] text-slate-400">
                        {subsList.filter((s) => s.partidoDisputado).length} con minutos · {subsList.filter((s) => !s.partidoDisputado).length} sin jugar
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs tabular-nums">
                        <thead>
                          <tr className="bg-slate-950/90 text-slate-400 uppercase text-[10px] font-black border-b border-slate-800">
                            <th className="py-2 px-3">Dor.</th>
                            <th className="py-2 px-3">Jugadora</th>
                            <th className="py-2 px-3">Participación</th>
                            <th className="py-2 px-3">Salida</th>
                            <th className="py-2 px-3 text-right">Min.</th>
                            <th className="py-2 px-3 text-center">G</th>
                            <th className="py-2 px-3 text-center">TA</th>
                            <th className="py-2 px-3 text-center">TR</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {subsList.length === 0 ? (
                            <tr>
                              <td colSpan={8} className="py-6 text-center text-slate-500">
                                No figuran suplentes en este acta.
                              </td>
                            </tr>
                          ) : (
                            renderLineupRows(subsList, true)
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>

                {/* Chronology of Match Events */}
                <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <h5 className="text-xs font-black uppercase tracking-wider text-cyan-300 flex items-center gap-2">
                      <ArrowLeftRight className="w-4 h-4" />
                      Cronología de Acontecimientos (Minutaje de Acta Cacheada)
                    </h5>
                    <span className="text-[11px] text-slate-400">
                      Sustituciones y expulsiones cronometradas; goles y amarillas resumidos arriba con enlace al acta oficial.
                    </span>
                  </div>
                  <ol className="space-y-2 tabular-nums">
                    {timeline
                      .sort((a, b) => a.minute - b.minute || a.sortOrder - b.sortOrder)
                      .map((ev, idx) => (
                        <li
                          key={`${ev.minute}-${ev.kind}-${idx}`}
                          className="flex items-start gap-3 text-xs bg-slate-900/70 border border-slate-800 rounded-xl px-3 py-2"
                        >
                          <span
                            className={`font-black px-2 py-0.5 rounded-md text-[11px] shrink-0 ${
                              ev.kind === 'sub'
                                ? 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                                : ev.kind === 'expulsion'
                                  ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                                  : 'bg-slate-800 text-slate-200 border border-slate-700'
                            }`}
                          >
                            {ev.minute}&apos;
                          </span>
                          <div className="min-w-0">
                            <span className="font-bold text-white block">{ev.title}</span>
                            <span className="text-slate-300">{ev.detail}</span>
                          </div>
                        </li>
                      ))}
                  </ol>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* VIEW MODE 3: SAME-TEAM PLAYER COMPARATOR */}
      {viewMode === 'compare' && teamMatches.length > 0 && (
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 shadow-xl space-y-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-800 pb-4">
            <div>
              <h4 className="text-base font-black text-white uppercase tracking-tight flex items-center gap-2">
                <GitCompare className="w-4 h-4 text-cyan-400" />
                Comparativa Interna de {activeTeam.shortName}
              </h4>
              <p className="text-xs text-slate-400 mt-0.5">
                Selecciona entre 2 y 4 jugadoras del mismo equipo para contrastar carga de minutos, participación y rendimiento por jornada.
              </p>
            </div>

            <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 rounded-xl p-1 self-start">
              <button
                type="button"
                onClick={() => setCompareChartMetric('minutos')}
                className={`px-3 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                  compareChartMetric === 'minutos' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                Minutos por jornada
              </button>
              <button
                type="button"
                onClick={() => setCompareChartMetric('goles')}
                className={`px-3 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                  compareChartMetric === 'goles' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                Goles por jornada
              </button>
            </div>
          </div>

          {/* Player selector chips */}
          <div className="flex flex-wrap gap-2">
            {sortedAndFilteredPlayers.map((pl) => {
              const activeIdx = comparePlayerKeys.indexOf(pl.playerKey);
              const isSelected = activeIdx >= 0;
              return (
                <button
                  key={pl.playerKey}
                  type="button"
                  onClick={() => toggleComparePlayer(pl.playerKey)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-cyan-950/60 border-cyan-500 text-white'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
                  }`}
                >
                  #{pl.dorsalMostFrequent} {getDisplayName(pl)} ({pl.partidosDisputados} PJ · {pl.goles}G)
                </button>
              );
            })}
          </div>

          {comparedPlayers.length < 2 ? (
            <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-6 text-center text-xs text-slate-400">
              Selecciona al menos 2 jugadoras arriba para visualizar la comparativa.
            </div>
          ) : (
            <>
              {/* Side by side comparison table */}
              <div className="overflow-x-auto border border-slate-800 rounded-2xl">
                <table className="w-full text-left border-collapse text-xs tabular-nums">
                  <thead>
                    <tr className="bg-slate-950 text-slate-400 uppercase text-[10px] font-black border-b border-slate-800">
                      <th className="py-3 px-4">Métrica</th>
                      {comparedPlayers.map((pl, idx) => (
                        <th key={pl.playerKey} className="py-3 px-4 text-right">
                          <span className="block text-white">
                            #{pl.dorsalMostFrequent} {getDisplayName(pl)}
                          </span>
                          <span
                            className={`inline-block w-8 h-1 rounded-full mt-1 ${COMPARE_BG_CLASSES[idx % COMPARE_BG_CLASSES.length]}`}
                          />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    <tr>
                      <td className="py-2.5 px-4 text-slate-400">Partidos convocada / disputados</td>
                      {comparedPlayers.map((pl) => (
                        <td key={pl.playerKey} className="py-2.5 px-4 text-right font-bold text-white">
                          {pl.partidosDisputados} / {pl.partidosConvocado}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-slate-400">Titularidades / Suplencias jugadas</td>
                      {comparedPlayers.map((pl) => (
                        <td key={pl.playerKey} className="py-2.5 px-4 text-right font-bold text-slate-200">
                          {pl.titularidades} Tit. · {pl.suplenciasConParticipacion} Sup.
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-slate-400">Minutos totales</td>
                      {comparedPlayers.map((pl) => (
                        <td key={pl.playerKey} className="py-2.5 px-4 text-right font-black text-cyan-300">
                          {pl.partidosConMinutosCompletos > 0 ? `${pl.minutosTotales}'` : 'N/D'}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-slate-400">Media minutos por partido jugado</td>
                      {comparedPlayers.map((pl) => (
                        <td key={pl.playerKey} className="py-2.5 px-4 text-right font-bold text-slate-200">
                          {pl.promedioMinutosPorPartido !== null ? `${pl.promedioMinutosPorPartido}'` : 'N/D'}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-slate-400">% Participación en el tramo</td>
                      {comparedPlayers.map((pl) => (
                        <td key={pl.playerKey} className="py-2.5 px-4 text-right font-bold text-white">
                          {pl.porcentajeParticipacion}%
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-slate-400">Goles marcados</td>
                      {comparedPlayers.map((pl) => (
                        <td key={pl.playerKey} className="py-2.5 px-4 text-right font-black text-emerald-400">
                          {pl.goles}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="py-2.5 px-4 text-slate-400">Tarjetas (TA / TR)</td>
                      {comparedPlayers.map((pl) => (
                        <td key={pl.playerKey} className="py-2.5 px-4 text-right font-bold text-amber-300">
                          {pl.tarjetasAmarillas} TA · {pl.tarjetasRojas + pl.doblesAmarillas} TR
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Multi-series Comparison Chart */}
              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4">
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={compareChartData} margin={{ top: 10, right: 20, left: -12, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis dataKey="name" stroke="#64748b" fontSize={11} tickLine={false} />
                      <YAxis
                        stroke="#64748b"
                        fontSize={11}
                        allowDecimals={false}
                        domain={compareChartMetric === 'minutos' ? [0, Math.max(duration.totalMinutes, 70)] : ['auto', 'auto']}
                        tickLine={false}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0f172a',
                          borderColor: '#334155',
                          borderRadius: '12px',
                          fontSize: '12px',
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: '11px' }} />
                      {comparedPlayers.map((pl, idx) => {
                        const key = `#${pl.dorsalMostFrequent} ${getDisplayName(pl)}`;
                        const color = COMPARE_COLORS[idx % COMPARE_COLORS.length];
                        return (
                          <Line
                            key={pl.playerKey}
                            type="monotone"
                            dataKey={key}
                            stroke={color}
                            strokeWidth={2.5}
                            connectNulls={false}
                            dot={{ r: 4, fill: color }}
                          />
                        );
                      })}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default RivalTeamPlayersView;
