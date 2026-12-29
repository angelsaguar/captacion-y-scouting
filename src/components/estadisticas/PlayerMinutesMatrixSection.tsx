import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Calendar,
  Check,
  Clock,
  Download,
  Edit3,
  Filter,
  Search,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CLUB_TEAMS } from '@/types';
import type {
  ClubMatchInput,
  ConflictResolutionChoice,
  JornadaMatrixColumn,
  MinutesConflictRecord,
  PlayerMinutesMatrixResult,
  PlayerMinutesMatrixRow,
} from '@/lib/playerMinutesMatrix';

export type MatrixSortTarget =
  | { type: 'total' }
  | { type: 'name' }
  | { type: 'jornada'; matchKey: string };

export type JornadaFilterMode = 'all' | 'last5' | 'range' | 'single';

interface PlayerMinutesMatrixSectionProps {
  matrix: PlayerMinutesMatrixResult;
  selectedTeam: string;
  onChangeTeam: (team: string) => void;
  selectedTemporada: string;
  onChangeTemporada: (temporada: string) => void;
  jornadaFilterMode: JornadaFilterMode;
  onChangeJornadaFilterMode: (mode: JornadaFilterMode) => void;
  jornadaFrom: number;
  onChangeJornadaFrom: (val: number) => void;
  jornadaTo: number;
  onChangeJornadaTo: (val: number) => void;
  specificJornadaKey: string;
  onChangeSpecificJornadaKey: (key: string) => void;
  allAvailableColumns: JornadaMatrixColumn[];
  playerSearch: string;
  onChangePlayerSearch: (q: string) => void;
  onlyWithMinutes: boolean;
  onChangeOnlyWithMinutes: (val: boolean) => void;
  sortTarget: MatrixSortTarget;
  sortDirection: 'asc' | 'desc';
  onToggleSort: (target: MatrixSortTarget) => void;
  onExportExcel: (filteredRows: PlayerMinutesMatrixRow[], visibleColumns: JornadaMatrixColumn[]) => void;
  onOpenManualStats?: (col: JornadaMatrixColumn) => void;
  onResolveConflict?: (conflict: MinutesConflictRecord, choice: ConflictResolutionChoice) => void;
  onResolveAllConflicts?: (conflicts: MinutesConflictRecord[], choice: ConflictResolutionChoice) => void;
}

function getMinuteIntensityClasses(
  minutos: number | null,
  maxDuration: number,
  hasConflict: boolean
): string {
  if (hasConflict) {
    return 'bg-amber-500/20 text-amber-200 border border-amber-400/60 ring-1 ring-amber-400/40 font-black';
  }
  if (minutos === null) {
    return 'bg-slate-950/50 text-slate-600 border border-slate-800/50 font-medium';
  }
  if (minutos <= 0) {
    return 'bg-slate-900/50 text-slate-500 border border-slate-800/60 font-semibold';
  }
  const ratio = maxDuration > 0 ? minutos / maxDuration : 0;
  if (ratio >= 0.9) {
    return 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-black';
  }
  if (ratio >= 0.5) {
    return 'bg-sky-500/15 text-sky-300 border border-sky-500/30 font-bold';
  }
  return 'bg-amber-500/10 text-amber-300 border border-amber-500/25 font-bold';
}

export default function PlayerMinutesMatrixSection({
  matrix,
  selectedTeam,
  onChangeTeam,
  selectedTemporada,
  onChangeTemporada,
  jornadaFilterMode,
  onChangeJornadaFilterMode,
  jornadaFrom,
  onChangeJornadaFrom,
  jornadaTo,
  onChangeJornadaTo,
  specificJornadaKey,
  onChangeSpecificJornadaKey,
  allAvailableColumns,
  playerSearch,
  onChangePlayerSearch,
  onlyWithMinutes,
  onChangeOnlyWithMinutes,
  sortTarget,
  sortDirection,
  onToggleSort,
  onExportExcel,
  onOpenManualStats,
  onResolveConflict,
  onResolveAllConflicts,
}: PlayerMinutesMatrixSectionProps) {
  const [showConflictsPanel, setShowConflictsPanel] = useState(false);

  const visibleColumns = matrix.columns;

  const filteredAndSortedRows = useMemo(() => {
    const q = playerSearch.trim().toLowerCase();
    const filtered = matrix.rows.filter((row) => {
      if (onlyWithMinutes && row.totalMinutos <= 0) return false;
      if (!q) return true;
      const haystack = `${row.fullName} ${row.dorsal} ${row.posicion}`.toLowerCase();
      return haystack.includes(q);
    });

    const sorted = [...filtered].sort((a, b) => {
      let cmp = 0;
      if (sortTarget.type === 'name') {
        cmp = a.fullName.localeCompare(b.fullName, 'es', { sensitivity: 'base' });
      } else if (sortTarget.type === 'jornada') {
        const valA = a.cellsByMatchKey[sortTarget.matchKey]?.minutos ?? -1;
        const valB = b.cellsByMatchKey[sortTarget.matchKey]?.minutos ?? -1;
        cmp = valA - valB;
        if (cmp === 0) {
          cmp = a.totalMinutos - b.totalMinutos;
        }
      } else {
        cmp = a.totalMinutos - b.totalMinutos;
      }

      if (cmp !== 0) {
        return sortDirection === 'asc' ? cmp : -cmp;
      }
      return (parseInt(a.dorsal, 10) || 999) - (parseInt(b.dorsal, 10) || 999);
    });

    return sorted;
  }, [matrix.rows, playerSearch, onlyWithMinutes, sortTarget, sortDirection]);

  const SortIndicator = ({ active }: { active: boolean }) => {
    if (!active) return <ArrowUpDown className="w-3 h-3 text-slate-600 inline ml-1" />;
    return sortDirection === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-emerald-400 inline ml-1" />
    ) : (
      <ArrowDown className="w-3 h-3 text-emerald-400 inline ml-1" />
    );
  };

  const canBuildManualStub = (col: JornadaMatrixColumn): boolean => {
    return Boolean(onOpenManualStats) && !col.hasReliableRffmMinutes;
  };

  return (
    <div className="bg-slate-900/40 border border-slate-800/80 p-5 rounded-3xl space-y-4 shadow-xl">
      {/* Header Row */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3">
          <div className="p-2.5 bg-cyan-500/10 border border-cyan-500/20 rounded-xl shrink-0">
            <Calendar className="w-5 h-5 text-cyan-400" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h5 className="font-extrabold text-sm text-white uppercase tracking-wider">
                Minutos Jugados por Jornada
              </h5>
              <span className="text-[10px] bg-cyan-500/10 border border-cyan-500/25 text-cyan-300 px-2.5 py-0.5 rounded-full font-bold">
                {visibleColumns.length}{' '}
                {visibleColumns.every((c) => c.hasOfficialJornada)
                  ? visibleColumns.length === 1
                    ? 'jornada disputada'
                    : 'jornadas disputadas'
                  : visibleColumns.length === 1
                    ? 'partido disputado'
                    : 'partidos disputados'}
              </span>
              {matrix.unplayedMatchesCount > 0 && (
                <span
                  className="text-[10px] bg-slate-800/80 border border-slate-700 text-slate-400 px-2 py-0.5 rounded-full font-semibold"
                  title="Los partidos futuros, aplazados o pendientes sin disputar no cuentan como 0 minutos confirmados."
                >
                  {matrix.unplayedMatchesCount} pendientes excluidos
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400 font-medium mt-0.5">
              Desglose exacto por jornada y total acumulado ({matrix.matchDurationMinutes}'/partido) • Fuente única unificada (RFFM + Manual)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Provenance summary pills */}
          {matrix.summary.rffmMinutesMatchesCount > 0 && (
            <span className="text-[10px] font-bold bg-blue-500/10 border border-blue-500/25 text-blue-300 px-2.5 py-1 rounded-xl flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>RFFM Auto: {matrix.summary.rffmMinutesMatchesCount}</span>
            </span>
          )}
          {matrix.summary.manualMinutesMatchesCount > 0 && (
            <span className="text-[10px] font-bold bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 px-2.5 py-1 rounded-xl flex items-center gap-1">
              <Edit3 className="w-3.5 h-3.5" />
              <span>Manual: {matrix.summary.manualMinutesMatchesCount}</span>
            </span>
          )}
          {matrix.summary.matchesMissingMinutesCount > 0 && (
            <span className="text-[10px] font-bold bg-amber-500/10 border border-amber-500/25 text-amber-300 px-2.5 py-1 rounded-xl">
              Sin acta/minutos: {matrix.summary.matchesMissingMinutesCount}
            </span>
          )}

          {/* Excel Export Button */}
          <Button
            type="button"
            onClick={() => onExportExcel(filteredAndSortedRows, visibleColumns)}
            disabled={filteredAndSortedRows.length === 0}
            className="bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs px-3.5 py-2 h-9 rounded-xl flex items-center gap-1.5 shadow cursor-pointer"
            title="Exportar resumen general y desglose por jornada a Excel (.xlsx)"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Exportar Excel</span>
          </Button>
        </div>
      </div>

      {/* Conflict Protection Banner */}
      {matrix.unresolvedConflicts.length > 0 && (
        <div className="bg-amber-950/40 border border-amber-500/40 rounded-2xl p-3.5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-start sm:items-center gap-2.5 text-amber-200 text-xs">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
              <div>
                <span className="font-black">
                  {matrix.unresolvedConflicts.length}{' '}
                  {matrix.unresolvedConflicts.length === 1
                    ? 'discrepancia detectada'
                    : 'discrepancias detectadas'}{' '}
                  entre registro manual y acta RFFM.
                </span>{' '}
                <span className="text-amber-300/90">
                  Tus minutos introducidos manualmente se mantienen protegidos sin sobrescribirse.
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowConflictsPanel((v) => !v)}
                className="text-[11px] font-black uppercase px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 cursor-pointer transition-all"
              >
                {showConflictsPanel ? 'Ocultar revisión' : 'Revisar diferencias'}
              </button>
            </div>
          </div>

          {showConflictsPanel && (
            <div className="space-y-2 pt-2 border-t border-amber-500/20">
              {onResolveAllConflicts && matrix.unresolvedConflicts.length > 1 && (
                <div className="flex flex-wrap items-center justify-end gap-2 pb-1">
                  <button
                    type="button"
                    onClick={() => onResolveAllConflicts(matrix.unresolvedConflicts, 'keep_manual')}
                    className="text-[10px] font-bold px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-emerald-300 border border-emerald-500/30 cursor-pointer"
                  >
                    Mantener todos los manuales
                  </button>
                  <button
                    type="button"
                    onClick={() => onResolveAllConflicts(matrix.unresolvedConflicts, 'use_rffm')}
                    className="text-[10px] font-bold px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-cyan-300 border border-cyan-500/30 cursor-pointer"
                  >
                    Aplicar todos desde RFFM
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-60 overflow-y-auto pr-1">
                {matrix.unresolvedConflicts.map((c) => (
                  <div
                    key={`${c.matchKey}-${c.playerId}`}
                    className="flex items-center justify-between gap-2 bg-slate-950/80 border border-amber-500/30 rounded-xl px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-white truncate">
                        {c.dorsal ? `#${c.dorsal} ` : ''}
                        {c.playerName}
                      </p>
                      <p className="text-[10px] text-slate-400 truncate">
                        {c.jornadaLabel} vs {c.rival} ({c.fecha})
                      </p>
                      <p className="text-[10px] mt-0.5">
                        <span className="text-emerald-300 font-bold">Manual: {c.manualMinutes}'</span>
                        <span className="text-slate-500 mx-1.5">•</span>
                        <span className="text-cyan-300 font-bold">RFFM: {c.rffmMinutes}'</span>
                      </p>
                    </div>
                    {onResolveConflict && (
                      <div className="flex flex-col gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => onResolveConflict(c, 'keep_manual')}
                          className="text-[10px] font-bold px-2 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/30 cursor-pointer"
                        >
                          Mantener {c.manualMinutes}'
                        </button>
                        <button
                          type="button"
                          onClick={() => onResolveConflict(c, 'use_rffm')}
                          className="text-[10px] font-bold px-2 py-1 rounded-lg bg-cyan-600/20 hover:bg-cyan-600/30 text-cyan-300 border border-cyan-500/30 cursor-pointer"
                        >
                          Usar RFFM {c.rffmMinutes}'
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Filters Toolbar */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 bg-slate-950/60 border border-slate-800/80 p-3 rounded-2xl">
        {/* Temporada */}
        <div className="flex flex-col gap-1">
          <label className="text-[9px] text-slate-400 font-extrabold uppercase tracking-wider flex items-center gap-1">
            <Filter className="w-3 h-3 text-cyan-400" />
            <span>Temporada</span>
          </label>
          <select
            value={selectedTemporada}
            onChange={(e) => onChangeTemporada(e.target.value)}
            className="bg-slate-900 text-white font-bold text-xs border border-slate-800 rounded-xl px-3 py-2 focus:outline-none focus:border-cyan-500 cursor-pointer"
          >
            <option value="TODAS">Todas las temporadas</option>
            {matrix.temporadaOptions.map((temp) => (
              <option key={temp} value={temp}>
                {temp}
              </option>
            ))}
          </select>
        </div>

        {/* Equipo */}
        <div className="flex flex-col gap-1">
          <label className="text-[9px] text-slate-400 font-extrabold uppercase tracking-wider flex items-center gap-1">
            <Users className="w-3 h-3 text-emerald-400" />
            <span>Equipo</span>
          </label>
          <select
            value={selectedTeam}
            onChange={(e) => onChangeTeam(e.target.value)}
            className="bg-slate-900 text-white font-bold text-xs border border-slate-800 rounded-xl px-3 py-2 focus:outline-none focus:border-cyan-500 cursor-pointer"
          >
            {CLUB_TEAMS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>

        {/* Jornada filter */}
        <div className="flex flex-col gap-1">
          <label className="text-[9px] text-slate-400 font-extrabold uppercase tracking-wider flex items-center gap-1">
            <Calendar className="w-3 h-3 text-blue-400" />
            <span>Jornadas</span>
          </label>
          <select
            value={jornadaFilterMode === 'single' ? `single:${specificJornadaKey}` : jornadaFilterMode}
            onChange={(e) => {
              const val = e.target.value;
              if (val === 'all' || val === 'last5' || val === 'range') {
                onChangeJornadaFilterMode(val);
              } else if (val.startsWith('single:')) {
                onChangeJornadaFilterMode('single');
                onChangeSpecificJornadaKey(val.slice('single:'.length));
              }
            }}
            className="bg-slate-900 text-white font-bold text-xs border border-slate-800 rounded-xl px-3 py-2 focus:outline-none focus:border-cyan-500 cursor-pointer"
          >
            <option value="all">Todas ({allAvailableColumns.length})</option>
            <option value="last5">Últimas 5 jornadas</option>
            <option value="range">Rango de jornadas</option>
            {allAvailableColumns.map((col) => (
              <option key={col.matchKey} value={`single:${col.matchKey}`}>
                {col.shortLabel} {col.subLabel ? `(${col.subLabel})` : ''} • {col.rival.slice(0, 18)}
              </option>
            ))}
          </select>
        </div>

        {/* Player search */}
        <div className="flex flex-col gap-1">
          <label className="text-[9px] text-slate-400 font-extrabold uppercase tracking-wider flex items-center gap-1">
            <Search className="w-3 h-3 text-amber-400" />
            <span>Jugador</span>
          </label>
          <div className="relative">
            <input
              type="text"
              value={playerSearch}
              onChange={(e) => onChangePlayerSearch(e.target.value)}
              placeholder="Nombre o dorsal..."
              className="w-full bg-slate-900 text-white font-semibold text-xs border border-slate-800 rounded-xl pl-3 pr-7 py-2 focus:outline-none focus:border-cyan-500 placeholder:text-slate-600"
            />
            {playerSearch && (
              <button
                type="button"
                onClick={() => onChangePlayerSearch('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white cursor-pointer"
                aria-label="Limpiar búsqueda"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Orden & Solo con minutos */}
        <div className="flex flex-col gap-1">
          <label className="text-[9px] text-slate-400 font-extrabold uppercase tracking-wider flex items-center gap-1">
            <Clock className="w-3 h-3 text-emerald-400" />
            <span>Orden / Vista</span>
          </label>
          <div className="flex items-center gap-1.5">
            <select
              value={
                sortTarget.type === 'jornada'
                  ? `jornada:${sortTarget.matchKey}`
                  : sortTarget.type
              }
              onChange={(e) => {
                const v = e.target.value;
                if (v === 'total') onToggleSort({ type: 'total' });
                else if (v === 'name') onToggleSort({ type: 'name' });
                else if (v.startsWith('jornada:')) {
                  onToggleSort({ type: 'jornada', matchKey: v.slice('jornada:'.length) });
                }
              }}
              className="flex-1 min-w-0 bg-slate-900 text-white font-bold text-xs border border-slate-800 rounded-xl px-2.5 py-2 focus:outline-none focus:border-cyan-500 cursor-pointer"
            >
              <option value="total">Total minutos</option>
              <option value="name">Nombre</option>
              {visibleColumns.map((col) => (
                <option key={col.matchKey} value={`jornada:${col.matchKey}`}>
                  Ordenar {col.shortLabel}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => onChangeOnlyWithMinutes(!onlyWithMinutes)}
              className={`px-2.5 py-2 rounded-xl text-[10px] font-black uppercase border transition-all cursor-pointer shrink-0 ${
                onlyWithMinutes
                  ? 'bg-emerald-600/20 border-emerald-500/40 text-emerald-300'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
              }`}
              title={
                onlyWithMinutes
                  ? 'Mostrando solo jugadores con minutos'
                  : 'Mostrando toda la plantilla (incluyendo 0 minutos)'
              }
            >
              {onlyWithMinutes ? '>0\'' : 'Todos'}
            </button>
          </div>
        </div>
      </div>

      {/* Optional Range Picker when "Rango de jornadas" is active */}
      {jornadaFilterMode === 'range' && allAvailableColumns.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 bg-slate-950/50 border border-slate-800/80 px-3.5 py-2.5 rounded-2xl text-xs">
          <span className="text-[10px] font-black uppercase text-slate-400 tracking-wider">
            Rango cronológico:
          </span>
          <div className="flex items-center gap-2">
            <label className="text-[11px] text-slate-400">Desde</label>
            <select
              value={jornadaFrom}
              onChange={(e) => onChangeJornadaFrom(Number(e.target.value))}
              className="bg-slate-900 border border-slate-800 rounded-lg px-2 py-1 text-xs font-bold text-white cursor-pointer"
            >
              {allAvailableColumns.map((c) => (
                <option key={c.matchKey} value={c.orderIndex}>
                  {c.shortLabel} ({c.fecha})
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-2">
            <label className="text-[11px] text-slate-400">Hasta</label>
            <select
              value={jornadaTo}
              onChange={(e) => onChangeJornadaTo(Number(e.target.value))}
              className="bg-slate-900 border border-slate-800 rounded-lg px-2 py-1 text-xs font-bold text-white cursor-pointer"
            >
              {allAvailableColumns.map((c) => (
                <option key={c.matchKey} value={c.orderIndex}>
                  {c.shortLabel} ({c.fecha})
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Legend Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400 px-1">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded bg-emerald-500/30 border border-emerald-500/50" />
            <span>≥ 90% partido</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded bg-sky-500/25 border border-sky-500/40" />
            <span>50%–89%</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded bg-amber-500/20 border border-amber-500/40" />
            <span>1%–49%</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded bg-slate-900 border border-slate-700" />
            <span>0' confirmados</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded bg-slate-950 border border-slate-800" />
            <span>— Sin acta/registro</span>
          </span>
        </div>
        <span className="text-[10px] font-bold text-slate-500">
          {filteredAndSortedRows.length} de {matrix.rows.length} jugadoras/es
        </span>
      </div>

      {/* Responsive Matrix Table */}
      {visibleColumns.length === 0 ? (
        <div className="h-44 flex flex-col items-center justify-center gap-2 text-slate-500 border border-dashed border-slate-800 rounded-2xl p-6 text-center">
          <Calendar className="w-6 h-6 text-slate-600" />
          <p className="text-xs font-bold uppercase tracking-wider">
            No hay jornadas disputadas registradas para el filtro actual
          </p>
          <p className="text-[11px] text-slate-500 max-w-md">
            Los partidos futuros o aplazados sin acta no se contabilizan como minutos disputados hasta que se celebren o registren estadísticas.
          </p>
        </div>
      ) : filteredAndSortedRows.length === 0 ? (
        <div className="h-36 flex items-center justify-center text-slate-500 text-xs font-bold uppercase border border-dashed border-slate-800 rounded-2xl">
          No hay jugadoras que coincidan con los filtros seleccionados
        </div>
      ) : (
        <div className="relative rounded-2xl border border-slate-800/90 bg-slate-950/70 overflow-hidden">
          <div className="overflow-x-auto max-h-[560px] overflow-y-auto">
            <table className="w-full border-collapse text-xs">
              <thead className="sticky top-0 z-30 bg-slate-950/95 backdrop-blur border-b border-slate-800">
                <tr>
                  {/* Sticky Left: JUGADOR */}
                  <th
                    className="sticky left-0 z-40 bg-slate-950 border-r border-slate-800 p-3 text-left min-w-[195px] sm:min-w-[230px]"
                  >
                    <button
                      type="button"
                      onClick={() => onToggleSort({ type: 'name' })}
                      className="flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-slate-300 hover:text-white cursor-pointer"
                    >
                      <span>Jugador</span>
                      <SortIndicator active={sortTarget.type === 'name'} />
                    </button>
                  </th>

                  {/* Scrollable Chronological Jornada Headers */}
                  {visibleColumns.map((col) => {
                    const isSortedCol =
                      sortTarget.type === 'jornada' && sortTarget.matchKey === col.matchKey;
                    const jornadaTypeHint = col.hasOfficialJornada
                      ? `${col.shortLabel}${col.subLabel ? ` (${col.subLabel})` : ''}`
                      : col.competicion === 'Amistoso'
                        ? `Partido amistoso (${col.fecha})`
                        : col.competicion === 'Copa'
                          ? `Copa / Torneo (${col.fecha})`
                          : `Partido de ${col.competicion} sin jornada oficial vinculada (${col.fecha})`;
                    const tooltip = `${jornadaTypeHint} • vs ${col.rival}${col.marcador ? ` (${col.marcador})` : ''} • ${
                      col.primaryOrigin === 'rffm'
                        ? 'Minutos automáticos RFFM'
                        : col.primaryOrigin === 'manual'
                          ? 'Minutos manuales'
                          : col.primaryOrigin === 'acta_baseline'
                            ? 'Acta histórica'
                            : 'Sin registro de minutos'
                    }`;

                    return (
                      <th
                        key={col.matchKey}
                        title={tooltip}
                        className="p-2 text-center min-w-[74px] border-r border-slate-800/60 align-top"
                      >
                        <div className="flex flex-col items-center gap-0.5">
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                onToggleSort({ type: 'jornada', matchKey: col.matchKey })
                              }
                              className={`text-[11px] font-black uppercase cursor-pointer transition-colors ${
                                isSortedCol
                                  ? 'text-emerald-400'
                                  : col.hasOfficialJornada
                                    ? 'text-white hover:text-cyan-300'
                                    : 'text-amber-200 hover:text-amber-100'
                              }`}
                            >
                              {col.shortLabel}
                              <SortIndicator active={isSortedCol} />
                            </button>
                            {canBuildManualStub(col) && (
                              <button
                                type="button"
                                onClick={() => onOpenManualStats?.(col)}
                                className="p-0.5 rounded bg-slate-800 hover:bg-emerald-600 text-slate-300 hover:text-white transition-colors cursor-pointer"
                                title={
                                  col.hasManualStats
                                    ? 'Editar minutos manuales de este partido'
                                    : 'Registrar minutos manuales (sin datos automáticos RFFM)'
                                }
                              >
                                <Edit3 className="w-2.5 h-2.5" />
                              </button>
                            )}
                          </div>
                          {col.subLabel && (
                            <span
                              className={`text-[8px] font-bold leading-none ${
                                col.hasOfficialJornada ? 'text-cyan-400/90' : 'text-amber-300/80'
                              }`}
                            >
                              {col.subLabel}
                            </span>
                          )}
                          <span className="text-[9px] text-slate-500 font-medium truncate max-w-[68px]">
                            {col.rival}
                          </span>
                          <span
                            className={`text-[8px] font-extrabold uppercase px-1.5 py-0.2 rounded ${
                              col.primaryOrigin === 'rffm'
                                ? 'text-cyan-300 bg-cyan-500/10'
                                : col.primaryOrigin === 'manual' ||
                                    col.primaryOrigin === 'acta_baseline'
                                  ? 'text-emerald-300 bg-emerald-500/10'
                                  : 'text-amber-300 bg-amber-500/10'
                            }`}
                          >
                            {col.primaryOrigin === 'rffm'
                              ? 'RFFM'
                              : col.primaryOrigin === 'manual' ||
                                  col.primaryOrigin === 'acta_baseline'
                                ? 'Manual'
                                : 'Pend.'}
                          </span>
                        </div>
                      </th>
                    );
                  })}

                  {/* Sticky Right: TOTAL */}
                  <th className="sticky right-0 z-40 bg-slate-950 border-l border-slate-800 p-3 text-right min-w-[92px]">
                    <button
                      type="button"
                      onClick={() => onToggleSort({ type: 'total' })}
                      className="inline-flex items-center justify-end gap-1 text-[10px] font-black uppercase tracking-wider text-emerald-300 hover:text-emerald-200 cursor-pointer ml-auto"
                    >
                      <span>Total</span>
                      <SortIndicator active={sortTarget.type === 'total'} />
                    </button>
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-800/60">
                {filteredAndSortedRows.map((row) => (
                  <tr
                    key={row.playerId}
                    className="hover:bg-slate-900/60 transition-colors group"
                  >
                    {/* Sticky Left Player Cell */}
                    <td className="sticky left-0 z-20 bg-slate-950/95 group-hover:bg-slate-900/95 border-r border-slate-800 px-3 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            {row.dorsal && (
                              <span className="text-[10px] font-black text-cyan-400 bg-cyan-500/10 border border-cyan-500/20 px-1.5 py-0.5 rounded-md shrink-0">
                                #{row.dorsal}
                              </span>
                            )}
                            <span className="font-bold text-white truncate max-w-[145px] sm:max-w-[175px]">
                              {row.fullName}
                            </span>
                          </div>
                          <span className="text-[9px] text-slate-500 font-semibold uppercase block mt-0.5">
                            {row.posicion} • {row.partidosDisputados} PJ
                          </span>
                        </div>
                        {row.unresolvedConflictCount > 0 && (
                          <span
                            title="Tiene diferencias entre minutos manuales y RFFM"
                            className="text-amber-400 shrink-0"
                          >
                            <AlertTriangle className="w-3.5 h-3.5" />
                          </span>
                        )}
                      </div>
                    </td>

                    {/* Jornada Cells */}
                    {visibleColumns.map((col) => {
                      const cell = row.cellsByMatchKey[col.matchKey];
                      const mins = cell ? cell.minutos : null;
                      const isConflict = Boolean(cell?.hasUnresolvedConflict);
                      const cellClass = getMinuteIntensityClasses(
                        mins,
                        col.matchDurationMinutes,
                        isConflict
                      );

                      const cellTooltip = isConflict
                        ? `${row.fullName} • ${col.shortLabel} vs ${col.rival}: Manual ${cell?.manualMinutes}' vs RFFM ${cell?.rffmMinutes}' (Manual conservado)`
                        : mins === null
                          ? `${row.fullName} • ${col.shortLabel} vs ${col.rival}: Sin acta/minutos registrados`
                          : `${row.fullName} • ${col.shortLabel} vs ${col.rival} (${col.fecha}): ${mins}' (${
                              cell?.titular ? 'Titular' : cell?.suplente ? 'Suplente' : 'Sin participación'
                            } • ${
                              cell?.origen === 'rffm'
                                ? 'RFFM'
                                : cell?.origen === 'manual'
                                  ? 'Manual'
                                  : 'Histórico'
                            })`;

                      return (
                        <td
                          key={col.matchKey}
                          className="p-1.5 text-center border-r border-slate-800/40"
                          title={cellTooltip}
                        >
                          <div
                            className={`inline-flex items-center justify-center min-w-[42px] px-1.5 py-1 rounded-lg text-[11px] tabular-nums ${cellClass}`}
                          >
                            {mins === null ? '—' : `${mins}'`}
                          </div>
                        </td>
                      );
                    })}

                    {/* Sticky Right Total Cell */}
                    <td className="sticky right-0 z-20 bg-slate-950/95 group-hover:bg-slate-900/95 border-l border-slate-800 px-3 py-2 text-right">
                      <span className="text-xs font-black text-emerald-400 tabular-nums">
                        {row.totalMinutos}'
                      </span>
                      <span className="text-[9px] text-slate-500 font-semibold block">
                        {row.partidosDisputados} part.
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export function buildManualMatchStubForColumn(
  col: JornadaMatrixColumn,
  teamName: string
): ClubMatchInput {
  if (col.clubMatch) return col.clubMatch;
  const hasOfficialRound = col.hasOfficialJornada && col.jornadaNumber > 0;
  return {
    id:
      col.matchId ||
      (col.codacta
        ? `manual-acta-${col.codacta}`
        : hasOfficialRound
          ? `manual-j${col.jornadaNumber}-${col.fechaIso}`
          : `manual-match-${col.fechaIso}`),
    team: teamName,
    rival: col.rival,
    fecha: col.fecha,
    tipo: col.tipo,
    competicion: col.competicion || 'Liga',
    estado: 'Finalizado',
    estadisticas: {
      temporada: col.temporada,
      ...(col.codacta || hasOfficialRound
        ? {
            rffm_meta: {
              source: 'rffm_calendar',
              ...(hasOfficialRound ? { jornada: col.jornadaNumber } : {}),
              ...(col.appJornada ? { appJornada: col.appJornada } : {}),
              ...(col.codacta ? { codacta: col.codacta } : {}),
            },
          }
        : {}),
    },
  };
}
