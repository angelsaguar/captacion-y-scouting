import React, { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  FileWarning,
  Filter,
  Globe,
  MapPin,
  PauseCircle,
  ShieldCheck,
} from 'lucide-react';
import { TeamCompetitionConfig } from '@/types/competitions';
import {
  buildCompetitionCalendarViewModel,
  CalendarMatchStatus,
  CalendarMatchViewItem,
} from '@/lib/competitionCalendarView';
import RivalBadge from '@/components/partidos/RivalBadge';
import { Button } from '@/components/ui/button';

interface RivalCompetitionCalendarProps {
  selectedClubTeam: string;
  competitionConfig: TeamCompetitionConfig;
  onOpenCompetitionManager?: () => void;
}

const STATUS_STYLE_MAP: Record<
  CalendarMatchStatus,
  { badgeClass: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  disputado: {
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
    Icon: CheckCircle2,
  },
  pendiente: {
    badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
    Icon: Clock,
  },
  suspendido: {
    badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/35',
    Icon: PauseCircle,
  },
  sin_acta: {
    badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
    Icon: FileWarning,
  },
};

export const RivalCompetitionCalendar: React.FC<RivalCompetitionCalendarProps> = ({
  selectedClubTeam,
  competitionConfig,
  onOpenCompetitionManager,
}) => {
  const [selectedJornada, setSelectedJornada] = useState<number | 'all'>('all');
  const [onlyOurClub, setOnlyOurClub] = useState<boolean>(false);

  const scopeSignature = `${selectedClubTeam}::${competitionConfig.temporadaId || ''}::${competitionConfig.competicionId || ''}::${competitionConfig.grupoId || ''}`;
  useEffect(() => {
    setSelectedJornada('all');
    setOnlyOurClub(false);
  }, [scopeSignature]);

  const calendarView = useMemo(
    () => buildCompetitionCalendarViewModel(selectedClubTeam, competitionConfig),
    [selectedClubTeam, competitionConfig]
  );

  const visibleMatches = useMemo(() => {
    return calendarView.matches.filter((m) => {
      if (selectedJornada !== 'all' && m.jornada !== selectedJornada) return false;
      if (onlyOurClub && !m.isOurClubMatch) return false;
      return true;
    });
  }, [calendarView.matches, selectedJornada, onlyOurClub]);

  const groupedByJornada = useMemo(() => {
    const groups: Array<{ jornada: number; fechaPrincipal: string; matches: CalendarMatchViewItem[] }> = [];
    const indexByJornada = new Map<number, number>();

    for (const item of visibleMatches) {
      let groupIdx = indexByJornada.get(item.jornada);
      if (groupIdx === undefined) {
        groupIdx = groups.length;
        indexByJornada.set(item.jornada, groupIdx);
        groups.push({
          jornada: item.jornada,
          fechaPrincipal: item.fecha || '',
          matches: [],
        });
      } else if (!groups[groupIdx].fechaPrincipal && item.fecha) {
        groups[groupIdx].fechaPrincipal = item.fecha;
      }
      groups[groupIdx].matches.push(item);
    }

    return groups;
  }, [visibleMatches]);

  const jornadaNumbers = useMemo(
    () => calendarView.jornadas.map((j) => j.jornada),
    [calendarView.jornadas]
  );

  const handleStepJornada = (direction: -1 | 1) => {
    if (jornadaNumbers.length === 0) return;
    if (selectedJornada === 'all') {
      setSelectedJornada(
        direction === 1 ? jornadaNumbers[0] : jornadaNumbers[jornadaNumbers.length - 1]
      );
      return;
    }
    const idx = jornadaNumbers.indexOf(selectedJornada);
    if (idx === -1) {
      setSelectedJornada('all');
      return;
    }
    const nextIdx = idx + direction;
    if (nextIdx >= 0 && nextIdx < jornadaNumbers.length) {
      setSelectedJornada(jornadaNumbers[nextIdx]);
    }
  };

  const isSeniorFemenino = selectedClubTeam.trim().toUpperCase() === 'SENIOR FEMENINO';
  const clubBadgeText = isSeniorFemenino ? 'SENIOR FEMENINO' : selectedClubTeam;

  return (
    <div className="space-y-5">
      {/* Encabezado del módulo Calendario */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 sm:p-5 shadow-xl space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-9 h-9 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400 shrink-0">
                <CalendarDays className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base sm:text-lg font-black text-white uppercase tracking-tight">
                  CALENDARIO DE COMPETICIÓN
                </h2>
                <p className="text-xs text-slate-400 font-medium">
                  {selectedClubTeam} · {calendarView.categoryName || 'Competición RFFM'}
                  {calendarView.temporada ? ` (${calendarView.temporada})` : ''}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              {calendarView.competicionId && calendarView.grupoId && (
                <span className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-cyan-300">
                  Temporada {calendarView.temporadaId || '22'} · Competición {calendarView.competicionId} · Grupo {calendarView.grupoId}
                </span>
              )}
              {competitionConfig.urlCalendario && (
                <a
                  href={competitionConfig.urlCalendario}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] font-bold text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-1 hover:underline px-2 py-1 rounded-lg bg-cyan-950/30 border border-cyan-800/30"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>Calendario oficial RFFM</span>
                </a>
              )}
            </div>
          </div>

          {/* Contadores resumen */}
          {calendarView.hasCalendarData && (
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 shrink-0">
              <div className="bg-slate-950/90 border border-slate-800 rounded-xl px-3 py-2 text-center">
                <span className="block text-[10px] uppercase font-bold text-slate-500">Partidos</span>
                <span className="text-sm font-black text-white">{calendarView.matches.length}</span>
              </div>
              <div className="bg-slate-950/90 border border-emerald-500/25 rounded-xl px-3 py-2 text-center">
                <span className="block text-[10px] uppercase font-bold text-emerald-400/80">Disputados</span>
                <span className="text-sm font-black text-emerald-300">{calendarView.disputadosCount}</span>
              </div>
              <div className="bg-slate-950/90 border border-sky-500/25 rounded-xl px-3 py-2 text-center">
                <span className="block text-[10px] uppercase font-bold text-sky-400/80">Pendientes</span>
                <span className="text-sm font-black text-sky-300">{calendarView.pendientesCount}</span>
              </div>
              <div className="bg-slate-950/90 border border-amber-500/25 rounded-xl px-3 py-2 text-center">
                <span className="block text-[10px] uppercase font-bold text-amber-400/80">Sin acta</span>
                <span className="text-sm font-black text-amber-300">{calendarView.sinActaCount}</span>
              </div>
              <div className="col-span-2 sm:col-span-1 bg-slate-950/90 border border-rose-500/25 rounded-xl px-3 py-2 text-center">
                <span className="block text-[10px] uppercase font-bold text-rose-400/80">Suspendidos</span>
                <span className="text-sm font-black text-rose-300">{calendarView.suspendidosCount}</span>
              </div>
            </div>
          )}
        </div>

        {/* Barra de controles: selector de jornada + todas las jornadas + filtro Senior Femenino / club */}
        {calendarView.hasCalendarData && (
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <label
                htmlFor="calendar-jornada-select"
                className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5"
              >
                <Calendar className="w-3.5 h-3.5 text-blue-400" />
                <span>Jornada:</span>
              </label>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleStepJornada(-1)}
                  disabled={
                    jornadaNumbers.length === 0 ||
                    (selectedJornada !== 'all' && jornadaNumbers.indexOf(selectedJornada) <= 0)
                  }
                  aria-label="Jornada anterior"
                  className="p-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-300 hover:text-white hover:border-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>

                <select
                  id="calendar-jornada-select"
                  value={selectedJornada}
                  onChange={(e) =>
                    setSelectedJornada(e.target.value === 'all' ? 'all' : parseInt(e.target.value, 10))
                  }
                  className="bg-slate-950 border border-blue-500/35 text-xs sm:text-sm text-white font-bold rounded-xl px-3 py-2 focus:outline-none focus:border-blue-400 cursor-pointer"
                >
                  <option value="all">
                    Todas las jornadas ({calendarView.jornadas.length} jornadas · {calendarView.matches.length} partidos)
                  </option>
                  {calendarView.jornadas.map((j) => (
                    <option key={j.jornada} value={j.jornada}>
                      Jornada {j.jornada}
                      {j.fechaPrincipal ? ` (${j.fechaPrincipal})` : ''} — {j.totalMatches} partidos
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() => handleStepJornada(1)}
                  disabled={
                    jornadaNumbers.length === 0 ||
                    (selectedJornada !== 'all' &&
                      jornadaNumbers.indexOf(selectedJornada) >= jornadaNumbers.length - 1)
                  }
                  aria-label="Jornada siguiente"
                  className="p-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-300 hover:text-white hover:border-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              {selectedJornada !== 'all' && (
                <button
                  type="button"
                  onClick={() => setSelectedJornada('all')}
                  className="text-xs font-bold text-cyan-300 hover:text-cyan-200 px-2.5 py-1.5 rounded-xl bg-cyan-950/40 border border-cyan-700/40 cursor-pointer"
                >
                  Ver todas las jornadas
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setOnlyOurClub((prev) => !prev)}
                disabled={calendarView.ourClubMatchesCount === 0}
                className={`px-3 py-2 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  onlyOurClub
                    ? 'bg-emerald-600/20 border-emerald-400/50 text-emerald-300 shadow-sm'
                    : 'bg-slate-950 border-slate-800 text-slate-300 hover:text-white hover:border-slate-700'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                <span>
                  {onlyOurClub
                    ? `Mostrando solo ${clubBadgeText} (${calendarView.ourClubMatchesCount})`
                    : `Destacar / filtrar ${clubBadgeText} (${calendarView.ourClubMatchesCount})`}
                </span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Contenido principal o estado vacío */}
      {!calendarView.hasCalendarData ? (
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-8 text-center space-y-4 shadow-xl">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-slate-800/80 border border-slate-700 flex items-center justify-center text-cyan-400">
            <CalendarDays className="w-7 h-7" />
          </div>
          <div className="space-y-1.5 max-w-xl mx-auto">
            <h3 className="text-base sm:text-lg font-black text-white uppercase tracking-tight">
              Sin datos de calendario disponibles
            </h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              No hay partidos federativos guardados en caché local para <strong>{selectedClubTeam}</strong>
              {calendarView.competicionId && calendarView.grupoId
                ? ` (Temporada ${calendarView.temporadaId || '22'} · Competición ${calendarView.competicionId} · Grupo ${calendarView.grupoId})`
                : ''}
              . Sincroniza el calendario oficial desde la gestión de competiciones para visualizar todas las jornadas y resultados.
            </p>
          </div>
          {onOpenCompetitionManager && (
            <div className="pt-1">
              <Button
                type="button"
                onClick={onOpenCompetitionManager}
                className="text-xs font-black uppercase tracking-wider bg-blue-600 hover:bg-blue-500 text-white px-5 py-2.5 rounded-xl cursor-pointer"
              >
                <Globe className="w-4 h-4 mr-1.5" />
                <span>Abrir Calendario & Rivales RFFM</span>
              </Button>
            </div>
          )}
        </div>
      ) : visibleMatches.length === 0 ? (
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-8 text-center space-y-3 shadow-xl">
          <Filter className="w-8 h-8 mx-auto text-slate-500" />
          <p className="text-sm font-bold text-slate-300">
            No hay partidos que coincidan con el filtro seleccionado.
          </p>
          <button
            type="button"
            onClick={() => {
              setSelectedJornada('all');
              setOnlyOurClub(false);
            }}
            className="text-xs font-bold text-cyan-400 hover:text-cyan-300 underline cursor-pointer"
          >
            Restablecer filtros de calendario
          </button>
        </div>
      ) : (
        <div className="space-y-5">
          {groupedByJornada.map((group) => (
            <section
              key={`jornada-group-${group.jornada}`}
              className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-xl"
            >
              {/* Cabecera de Jornada */}
              <div className="px-4 py-3 bg-slate-950/80 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="px-2.5 py-1 rounded-lg bg-blue-500/15 border border-blue-500/30 text-blue-300 text-xs font-black uppercase tracking-wider">
                    Jornada {group.jornada}
                  </span>
                  <span className="text-xs font-semibold text-slate-400">
                    {group.fechaPrincipal || 'Fecha por confirmar'}
                  </span>
                </div>
                <span className="text-[11px] font-bold text-slate-400">
                  {group.matches.length} {group.matches.length === 1 ? 'partido' : 'partidos'}
                </span>
              </div>

              {/* Lista de encuentros */}
              <div className="divide-y divide-slate-800/70">
                {group.matches.map((m) => {
                  const statusCfg = STATUS_STYLE_MAP[m.status];
                  const StatusIcon = statusCfg.Icon;

                  return (
                    <div
                      key={m.id}
                      className={`p-3.5 sm:px-5 sm:py-3.5 transition-colors flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
                        m.isOurClubMatch
                          ? 'bg-emerald-950/25 border-l-4 border-l-emerald-400'
                          : 'hover:bg-slate-800/30'
                      }`}
                    >
                      {/* Metadatos: jornada, fecha/hora, campo y badge nuestro equipo */}
                      <div className="flex flex-wrap items-center gap-2 lg:w-64 shrink-0">
                        <span className="text-[11px] font-mono font-bold px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-300">
                          J.{m.jornada}
                        </span>
                        <span className="text-xs font-semibold text-slate-300">
                          {m.fecha || 'Fecha pendiente'}
                          {m.hora ? ` · ${m.hora}` : ''}
                        </span>
                        {m.isOurClubMatch && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-[10px] font-black uppercase tracking-wider">
                            <ShieldCheck className="w-3 h-3" />
                            <span>{clubBadgeText}</span>
                          </span>
                        )}
                        {m.campo && (
                          <span
                            className="w-full text-[11px] text-slate-500 flex items-center gap-1 truncate"
                            title={m.campo}
                          >
                            <MapPin className="w-3 h-3 shrink-0 text-slate-600" />
                            <span className="truncate">{m.campo}</span>
                          </span>
                        )}
                      </div>

                      {/* Enfrentamiento: Local - Resultado - Visitante */}
                      <div className="flex-1 grid grid-cols-[1fr_auto_1fr] items-center gap-2 sm:gap-4 min-w-0">
                        {/* Local */}
                        <div className="flex items-center justify-end gap-2 min-w-0 text-right">
                          <span
                            className={`text-xs sm:text-sm truncate ${
                              m.isLocalOurClub
                                ? 'font-black text-emerald-300'
                                : 'font-bold text-slate-100'
                            }`}
                            title={m.local}
                          >
                            {m.local}
                          </span>
                          {m.escudoLocal ? (
                            <img
                              src={m.escudoLocal}
                              alt={m.local}
                              className="w-6 h-6 object-contain rounded bg-white/5 p-0.5 shrink-0"
                              onError={(e) => {
                                (e.currentTarget as HTMLImageElement).style.display = 'none';
                              }}
                            />
                          ) : (
                            <RivalBadge rivalName={m.local} size="xs" />
                          )}
                        </div>

                        {/* Resultado */}
                        <div
                          className={`px-3 py-1.5 rounded-xl border font-mono text-xs sm:text-sm font-black min-w-[68px] text-center shrink-0 ${
                            m.hasScore
                              ? m.isOurClubMatch
                                ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-200'
                                : 'bg-slate-950 border-slate-700 text-amber-300'
                              : 'bg-slate-950/70 border-slate-800 text-slate-400'
                          }`}
                        >
                          {m.resultadoLabel}
                        </div>

                        {/* Visitante */}
                        <div className="flex items-center justify-start gap-2 min-w-0 text-left">
                          {m.escudoVisitante ? (
                            <img
                              src={m.escudoVisitante}
                              alt={m.visitante}
                              className="w-6 h-6 object-contain rounded bg-white/5 p-0.5 shrink-0"
                              onError={(e) => {
                                (e.currentTarget as HTMLImageElement).style.display = 'none';
                              }}
                            />
                          ) : (
                            <RivalBadge rivalName={m.visitante} size="xs" />
                          )}
                          <span
                            className={`text-xs sm:text-sm truncate ${
                              m.isVisitanteOurClub
                                ? 'font-black text-emerald-300'
                                : 'font-bold text-slate-100'
                            }`}
                            title={m.visitante}
                          >
                            {m.visitante}
                          </span>
                        </div>
                      </div>

                      {/* Estado y enlace de acta */}
                      <div className="flex items-center justify-between lg:justify-end gap-2 lg:w-52 shrink-0">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-[11px] font-bold ${statusCfg.badgeClass}`}
                        >
                          <StatusIcon className="w-3.5 h-3.5 shrink-0" />
                          <span>{m.statusLabel}</span>
                        </span>

                        {m.actaUrl && m.codacta && (
                          <a
                            href={m.actaUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Abrir acta oficial en RFFM"
                            className="text-[11px] font-bold text-slate-300 hover:text-cyan-300 px-2 py-1 rounded-lg bg-slate-950 border border-slate-800 hover:border-cyan-500/40 inline-flex items-center gap-1 transition-colors"
                          >
                            <span>Acta</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
};
