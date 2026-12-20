import React from 'react';
import {
  AlertTriangle,
  Calendar,
  Info,
  MapPin,
  Shield,
  Users,
} from 'lucide-react';
import {
  getPlayerPositionOption,
  PlayerPositionCode,
} from '@/lib/playerPositionsStore';
import {
  buildTacticalPitchLayout,
  LineupConfidenceLevel,
  ProbableLineupPlayer,
  ProbableLineupPrediction,
} from '@/lib/probableLineupPredictor';
import { resolvePlayerVisibleIdentity } from '@/lib/rffmPlayerStatsStore';
import { DataCompletenessLevel } from '@/lib/statisticalReportBuilder';
import { PlayerPositionSelect } from './PlayerPositionSelect';
import { PrintSectionHeader } from './StatisticalReportPrintLayout';

interface ProbableLineupPitchSectionProps {
  prediction: ProbableLineupPrediction;
  showFullNamesActive: boolean;
  onAssignPosition?: (
    player: { codjugador: string; playerKey: string },
    position: PlayerPositionCode | null
  ) => Promise<boolean | void> | boolean | void;
}

function getConfidenceBadgeClasses(level: LineupConfidenceLevel): string {
  if (level === 'alta') {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35 print:bg-emerald-50 print:text-emerald-800 print:border-emerald-300';
  }
  if (level === 'media') {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/35 print:bg-amber-50 print:text-amber-800 print:border-amber-300';
  }
  return 'bg-rose-500/15 text-rose-300 border-rose-500/35 print:bg-rose-50 print:text-rose-800 print:border-rose-300';
}

function getConfidenceRingClasses(level: LineupConfidenceLevel): string {
  if (level === 'alta') {
    return 'border-emerald-400 ring-2 ring-emerald-500/30';
  }
  if (level === 'media') {
    return 'border-amber-400 ring-2 ring-amber-500/30';
  }
  return 'border-rose-400 ring-2 ring-rose-500/25';
}

function getConfidenceLabel(level: LineupConfidenceLevel): string {
  if (level === 'alta') return 'Alta';
  if (level === 'media') return 'Media';
  return 'Baja';
}

function getRotationLabel(role: ProbableLineupPlayer['rotacionStatus']): string {
  if (role === 'fija') return 'Titular habitual';
  if (role === 'rotacion') return 'En rotación';
  if (role === 'revulsivo') return 'Revulsiva';
  return 'Ocasional';
}

function formatPredictedPlayerName(
  player: ProbableLineupPlayer,
  showFullNamesActive: boolean
): string {
  const resolved = resolvePlayerVisibleIdentity(
    {
      authorizedName: player.authorizedName,
      initials: player.initials,
      codjugador: player.codjugador,
      dorsalMostFrequent: player.dorsalMostFrequent,
    },
    showFullNamesActive
  );
  return resolved.displayName;
}

const PitchPlayerNode: React.FC<{
  player: ProbableLineupPlayer;
  showFullNamesActive: boolean;
}> = ({ player, showFullNamesActive }) => {
  const displayName = formatPredictedPlayerName(player, showFullNamesActive);
  const dorsalText =
    player.dorsalMostFrequent && player.dorsalMostFrequent !== '—'
      ? player.dorsalMostFrequent
      : '?';
  const effectivePos = player.assignedPosition;
  const posMeta = getPlayerPositionOption(effectivePos);
  const isGoalkeeper = effectivePos === 'POR';

  return (
    <div className="flex flex-col items-center gap-1 min-w-[82px] max-w-[126px] sm:max-w-[140px]">
      <div className="relative flex items-center justify-center">
        <div
          className={`w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center font-black text-xs sm:text-sm shadow-lg border-2 ${
            isGoalkeeper
              ? 'bg-cyan-600 text-white print:bg-cyan-700'
              : effectivePos
                ? 'bg-slate-900 text-white print:bg-slate-800'
                : 'bg-slate-950 text-slate-300 print:bg-slate-700'
          } ${getConfidenceRingClasses(player.confidenceLevel)}`}
        >
          {dorsalText}
        </div>
        <span
          className={`absolute -top-1.5 -right-2.5 px-1.5 py-0.5 rounded-full text-[9px] font-black border shadow ${
            player.confidenceLevel === 'alta'
              ? 'bg-emerald-600 text-white border-emerald-300'
              : player.confidenceLevel === 'media'
                ? 'bg-amber-600 text-white border-amber-300'
                : 'bg-rose-700 text-white border-rose-300'
          }`}
        >
          {player.probabilidadTitularidadPct}%
        </span>
      </div>

      <div className="bg-slate-950/90 border border-slate-700/80 rounded-lg px-2 py-1 text-center shadow-md print:bg-white print:border-slate-400">
        <p className="text-[10px] sm:text-[11px] font-bold text-white print:text-slate-950 leading-tight truncate max-w-[114px] sm:max-w-[128px]">
          {displayName}
        </p>
        <div className="flex items-center justify-center gap-1 mt-0.5 flex-wrap">
          {effectivePos ? (
            <span
              title={posMeta?.label || effectivePos}
              className={`px-1.5 py-0.2 rounded text-[9px] font-black ${
                isGoalkeeper
                  ? 'bg-cyan-500/20 text-cyan-300 print:bg-cyan-100 print:text-cyan-900'
                  : 'bg-blue-500/20 text-blue-200 print:bg-blue-100 print:text-blue-900'
              }`}
            >
              {effectivePos}
            </span>
          ) : (
            <span className="px-1 py-0.2 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 print:bg-amber-50 print:text-amber-900 print:border-amber-300 text-[8px] font-black uppercase">
              POSICIÓN SIN ASIGNAR
            </span>
          )}
          <span
            className={`text-[9px] font-bold ${
              player.confidenceLevel === 'alta'
                ? 'text-emerald-300 print:text-emerald-800'
                : player.confidenceLevel === 'media'
                  ? 'text-amber-300 print:text-amber-800'
                  : 'text-rose-300 print:text-rose-800'
            }`}
          >
            {getConfidenceLabel(player.confidenceLevel)}
          </span>
        </div>
      </div>
    </div>
  );
};

export const ProbableLineupPitchSection: React.FC<ProbableLineupPitchSectionProps> = ({
  prediction,
  showFullNamesActive,
  onAssignPosition,
}) => {
  const qualityLevel: DataCompletenessLevel = !prediction.hasSufficientData
    ? 'no_disponible'
    : prediction.overallConfidence === 'alta'
      ? 'completo'
      : 'parcial';

  const qualityLabel = !prediction.hasSufficientData
    ? 'Sin actas suficientes'
    : `Confianza ${getConfidenceLabel(prediction.overallConfidence)}`;

  const pitchLayout = buildTacticalPitchLayout(prediction.starters);
  const { nextMatch } = prediction;

  return (
    <section className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-7 shadow-xl space-y-6 print:bg-white print:text-slate-950 print:border-none print:shadow-none print:p-0 print:break-before-page">
      <PrintSectionHeader
        id="sec-h"
        code="H"
        title="Posible Alineación Titular del Próximo Partido"
        subtitle="Estimación estadística elaborada exclusivamente con actas RFFM cacheadas, calendario y posiciones guardadas en IndexedDB"
        quality={qualityLevel}
        qualityLabel={qualityLabel}
      />

      {/* Next Match & Prediction Scope Header */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 print:grid-cols-3">
        <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3.5 print:bg-slate-50 print:border-slate-300">
          <span className="text-[10px] font-bold uppercase text-slate-400 print:text-slate-600 block">
            Equipo Analizado
          </span>
          <span className="text-sm font-black text-white print:text-slate-950 block mt-0.5 truncate">
            {prediction.analyzedTeamName}
          </span>
          <span className="text-[11px] text-slate-400 print:text-slate-600 block mt-0.5">
            {prediction.competitionScope.categoryName || 'Competición RFFM'}
          </span>
        </div>

        <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3.5 print:bg-slate-50 print:border-slate-300">
          <span className="text-[10px] font-bold uppercase text-slate-400 print:text-slate-600 flex items-center gap-1">
            <Shield className="w-3 h-3 text-blue-400 print:text-slate-700" />
            <span>Próximo Rival y Condición</span>
          </span>
          {nextMatch.found ? (
            <>
              <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                <span className="text-sm font-black text-white print:text-slate-950 truncate">
                  {nextMatch.rivalName}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase border ${
                    nextMatch.esLocal
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35 print:bg-emerald-50 print:text-emerald-800 print:border-emerald-300'
                      : 'bg-blue-500/15 text-blue-300 border-blue-500/35 print:bg-blue-50 print:text-blue-800 print:border-blue-300'
                  }`}
                >
                  {nextMatch.esLocal ? 'Local' : 'Visitante'}
                </span>
              </div>
              <span className="text-[11px] text-slate-400 print:text-slate-600 flex items-center gap-1 mt-0.5">
                <Calendar className="w-3 h-3" />
                <span>
                  Jornada {nextMatch.jornada ?? 'N/D'} • {nextMatch.fecha || 'Fecha sin definir'}
                  {nextMatch.hora ? ` · ${nextMatch.hora}` : ''}
                </span>
              </span>
            </>
          ) : (
            <span className="text-xs font-semibold text-amber-300 print:text-amber-900 block mt-1">
              Sin próximo partido programado en calendario
            </span>
          )}
        </div>

        <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3.5 print:bg-slate-50 print:border-slate-300">
          <span className="text-[10px] font-bold uppercase text-slate-400 print:text-slate-600 block">
            Base de Cálculo (Solo Caché Local)
          </span>
          <span className="text-sm font-black text-cyan-300 print:text-slate-950 block mt-0.5">
            {prediction.lastActaJornadaUsed !== null
              ? `Última jornada usada: J${prediction.lastActaJornadaUsed}`
              : 'Sin actas cacheadas'}
          </span>
          <span className="text-[11px] text-slate-400 print:text-slate-600 block mt-0.5">
            {prediction.actasAnalyzedCount} acta(s) analizada(s) • Ventana reciente: últ.{' '}
            {prediction.actasRecentWindowCount}
          </span>
        </div>
      </div>

      {/* Informative notice when calendar has no upcoming match */}
      {!nextMatch.found && nextMatch.reasonIfMissing && (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-3.5 flex items-start gap-2.5 text-xs text-amber-200 print:bg-amber-50 print:border-amber-300 print:text-amber-950">
          <AlertTriangle className="w-4 h-4 text-amber-400 print:text-amber-700 flex-shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Próximo encuentro no disponible en el calendario almacenado</p>
            <p className="text-amber-200/90 print:text-amber-900 mt-0.5">
              {nextMatch.reasonIfMissing}
              {prediction.hasSufficientData
                ? ' La estimación siguiente muestra el posible once titular según la dinámica reciente de las actas ya descargadas.'
                : ''}
            </p>
          </div>
        </div>
      )}

      {/* Next match venue detail if available */}
      {nextMatch.found && nextMatch.campo && (
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 print:text-slate-600 px-1">
          <MapPin className="w-3.5 h-3.5 text-slate-500" />
          <span>Instalación prevista: {nextMatch.campo}</span>
          {nextMatch.status === 'aplazado' && (
            <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 font-bold">
              Encuentro marcado como aplazado/pendiente de reprogramar
            </span>
          )}
        </div>
      )}

      {!prediction.hasSufficientData ? (
        <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-6 text-center space-y-2 print:bg-slate-50 print:border-slate-300">
          <Users className="w-8 h-8 text-slate-500 mx-auto" />
          <p className="text-sm font-black text-white print:text-slate-950">
            Datos insuficientes para estimar el once titular
          </p>
          <p className="text-xs text-slate-400 print:text-slate-700 max-w-2xl mx-auto">
            {prediction.insufficiencyReason}
          </p>
        </div>
      ) : (
        <>
          {/* 2D Football Pitch Representation */}
          <div className="space-y-3 print:break-inside-avoid">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950">
                Representación Gráfica del Posible Once ({prediction.starters.length}{' '}
                {prediction.starters.length === 1 ? 'jugadora' : 'jugadoras'})
              </h4>
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-500/30 text-[10px] font-bold text-cyan-200 print:bg-cyan-50 print:text-cyan-900 print:border-cyan-300">
                  {pitchLayout.assignedCount}/{prediction.starters.length} con posición
                </span>
                {pitchLayout.unassignedCount > 0 && (
                  <span className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 text-[10px] font-bold text-amber-300 print:bg-amber-50 print:text-amber-900 print:border-amber-300">
                    {pitchLayout.unassignedCount} sin asignar
                  </span>
                )}
                <span className="text-[11px] font-semibold text-slate-400 print:text-slate-700">
                  {prediction.formationSupported && prediction.formationLabel
                    ? `Distribución: ${prediction.formationLabel}`
                    : 'Demarcación según posiciones guardadas'}
                </span>
              </div>
            </div>

            <div className="relative overflow-hidden rounded-3xl border-2 border-emerald-700/60 bg-gradient-to-b from-emerald-950 via-emerald-900/95 to-emerald-950 p-4 sm:p-6 shadow-2xl print:bg-emerald-50 print:border-emerald-700 print:shadow-none">
              {/* Pitch markings overlay (pure CSS aesthetic pitch lines) */}
              <div className="pointer-events-none absolute inset-3 rounded-2xl border border-white/25 print:border-emerald-700/35" />
              <div className="pointer-events-none absolute left-3 right-3 top-1/2 h-px bg-white/20 print:bg-emerald-700/30" />
              <div className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-24 h-24 rounded-full border border-white/20 print:border-emerald-700/30" />
              <div className="pointer-events-none absolute left-1/2 bottom-3 -translate-x-1/2 w-48 sm:w-64 h-16 border border-b-0 border-white/25 print:border-emerald-700/35 rounded-t-lg" />
              <div className="pointer-events-none absolute left-1/2 top-3 -translate-x-1/2 w-48 sm:w-64 h-14 border border-t-0 border-white/20 print:border-emerald-700/30 rounded-b-lg" />

              <div className="relative z-10 flex flex-col justify-between gap-5 min-h-[400px] sm:min-h-[440px]">
                {/* Notice bar inside pitch */}
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-950/75 border border-white/15 rounded-xl px-3 py-1.5 text-[10px] text-slate-200 print:bg-white/90 print:border-emerald-700/30 print:text-slate-900">
                  <span className="font-bold">
                    Once más probable para{' '}
                    {nextMatch.found
                      ? `J${nextMatch.jornada} vs ${nextMatch.rivalName}`
                      : prediction.analyzedTeamName}
                  </span>
                  <span className="text-slate-300 print:text-slate-700">
                    {pitchLayout.manualAssignedCount > 0
                      ? 'Ubicación según posiciones asignadas manualmente (codjugador)'
                      : 'Asigna cada POSICIÓN en la tabla inferior para situarlas en su demarcación'}
                  </span>
                </div>

                {/* Unassigned players band (strictly separated, never guessed into tactical lines) */}
                {pitchLayout.unassignedPlayers.length > 0 && (
                  <div className="bg-slate-950/65 border border-dashed border-amber-400/45 rounded-2xl p-3 space-y-2 print:bg-white/90 print:border-amber-500">
                    <div className="flex items-center justify-between gap-2 px-1">
                      <span className="text-[10px] font-black uppercase tracking-wider text-amber-300 print:text-amber-900">
                        POSICIÓN SIN ASIGNAR ({pitchLayout.unassignedPlayers.length})
                      </span>
                      <span className="text-[10px] text-slate-300 print:text-slate-700">
                        Sin demarcación asignada en caché local
                      </span>
                    </div>
                    <div className="flex flex-wrap items-start justify-center gap-3 sm:gap-5">
                      {pitchLayout.unassignedPlayers.map((player) => (
                        <PitchPlayerNode
                          key={player.playerKey}
                          player={player}
                          showFullNamesActive={showFullNamesActive}
                        />
                      ))}
                    </div>
                  </div>
                )}

                {/* Tactical assigned outfield rows from Attack (top) -> Defense (bottom) */}
                {pitchLayout.tacticalFieldRows.length > 0 && (
                  <div className="flex flex-col gap-5 sm:gap-6 items-center justify-center py-2">
                    {pitchLayout.tacticalFieldRows.map((row) => (
                      <div key={row.key} className="w-full space-y-1.5">
                        <div className="flex items-center justify-center">
                          <span className="px-2 py-0.5 rounded bg-slate-950/55 text-[9px] font-black uppercase tracking-widest text-emerald-200/80 print:bg-white/80 print:text-emerald-950">
                            {row.label}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-start justify-center gap-3 sm:gap-6 w-full">
                          {row.players.map((player) => (
                            <PitchPlayerNode
                              key={player.playerKey}
                              player={player}
                              showFullNamesActive={showFullNamesActive}
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Goalkeeper zone at bottom */}
                <div className="flex flex-col items-center justify-end pt-2">
                  {pitchLayout.goalkeepers.length > 0 ? (
                    <div className="flex flex-wrap items-center justify-center gap-4">
                      {pitchLayout.goalkeepers.map((gk) => (
                        <PitchPlayerNode
                          key={gk.playerKey}
                          player={gk}
                          showFullNamesActive={showFullNamesActive}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="px-3 py-1.5 rounded-xl bg-slate-950/80 border border-white/15 text-[11px] text-slate-300 print:bg-white print:text-slate-800 print:border-slate-400">
                      Portería: sin jugadora asignada como POR ni marcada en acta (portero=&quot;1&quot;)
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Reliability notes */}
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4 space-y-2 print:bg-slate-50 print:border-slate-300 print:break-inside-avoid">
            <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-cyan-400 print:text-slate-900">
              <Info className="w-3.5 h-3.5" />
              <span>Criterios de Predicción y Notas de Fiabilidad</span>
            </div>
            <ul className="space-y-1 text-[11px] text-slate-300 print:text-slate-800 leading-relaxed">
              {prediction.reliabilityNotes.map((note, idx) => (
                <li key={idx}>• {note}</li>
              ))}
            </ul>
          </div>

          {/* Individual Analysis Table with editable POSICIÓN */}
          <div className="space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
              <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950">
                Análisis Individual del Once Probable
              </h4>
              <span className="text-[10px] text-slate-400 print:hidden">
                Asigna la POSICIÓN habitual junto a cada jugadora (guardado permanente por codjugador en IndexedDB)
              </span>
            </div>
            <div className="overflow-x-auto border border-slate-800 rounded-2xl print:border-slate-300">
              <table className="w-full text-[11px] text-left">
                <thead className="bg-slate-950 text-slate-400 uppercase font-black text-[10px] print:bg-slate-100 print:text-slate-700">
                  <tr>
                    <th className="px-3 py-2.5">Jugadora</th>
                    <th className="px-2 py-2.5">POSICIÓN</th>
                    <th className="px-2 py-2.5 text-center">Tit. Totales</th>
                    <th className="px-2 py-2.5 text-center">Tit. Últ. 5</th>
                    <th className="px-2 py-2.5 text-center">Minutos Disputados</th>
                    <th className="px-2 py-2.5 text-center">Part. Reciente</th>
                    <th className="px-2 py-2.5 text-center">Prob. Titularidad</th>
                    <th className="px-3 py-2.5 text-center">Confianza</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 print:divide-slate-200 text-slate-200 print:text-slate-900">
                  {prediction.starters.map((p) => {
                    const name = formatPredictedPlayerName(p, showFullNamesActive);
                    return (
                      <tr key={p.playerKey} className="hover:bg-slate-800/30">
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono text-[10px] text-slate-400 print:text-slate-600">
                              #{p.dorsalMostFrequent}
                            </span>
                            <span className="font-bold text-white print:text-slate-950">{name}</span>
                            {p.reliablePositionLabel && (
                              <span
                                title="Indicador oficial de portería en acta RFFM"
                                className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 print:bg-cyan-100 print:text-cyan-900 text-[9px] font-black"
                              >
                                {p.reliablePositionLabel} (Acta)
                              </span>
                            )}
                            <span className="text-[10px] text-slate-400 print:text-slate-600">
                              ({getRotationLabel(p.rotacionStatus)})
                            </span>
                          </div>
                        </td>
                        <td className="px-2 py-2 whitespace-nowrap">
                          {onAssignPosition ? (
                            <PlayerPositionSelect
                              compact
                              value={p.manualPosition}
                              playerLabel={name}
                              onChange={(nextPos) =>
                                onAssignPosition(
                                  { codjugador: p.codjugador, playerKey: p.playerKey },
                                  nextPos
                                )
                              }
                            />
                          ) : (
                            <span className="text-[10px] font-bold text-slate-300">
                              {p.assignedPosition ?? 'POSICIÓN SIN ASIGNAR'}
                            </span>
                          )}
                        </td>
                        <td className="px-2 py-2 text-center font-semibold">
                          {p.titularidadesTotales}/{prediction.actasAnalyzedCount}{' '}
                          <span className="text-slate-400 print:text-slate-600">
                            ({p.frecuenciaTitularidadPct}%)
                          </span>
                        </td>
                        <td className="px-2 py-2 text-center font-black text-emerald-300 print:text-emerald-800">
                          {p.titularidadesUltimos5}/{p.actasEnUltimos5}
                        </td>
                        <td className="px-2 py-2 text-center font-mono">
                          {p.minutosDisputados !== null ? `${p.minutosDisputados}'` : 'N/D'}
                        </td>
                        <td className="px-2 py-2 text-center">
                          {p.participacionRecienteCount}/{p.actasEnUltimos5} ({p.participacionRecientePct}%)
                        </td>
                        <td className="px-2 py-2 text-center">
                          <div className="inline-flex items-center gap-2">
                            <div className="w-16 h-1.5 bg-slate-800 print:bg-slate-200 rounded-full overflow-hidden hidden sm:block">
                              <div
                                className="h-full bg-emerald-500 print:bg-slate-800"
                                style={{ width: `${p.probabilidadTitularidadPct}%` }}
                              />
                            </div>
                            <span className="font-black text-white print:text-slate-950">
                              {p.probabilidadTitularidadPct}%
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2 text-center">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-black uppercase ${getConfidenceBadgeClasses(
                              p.confidenceLevel
                            )}`}
                          >
                            {getConfidenceLabel(p.confidenceLevel)}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Alternatives to the Starting XI with editable POSICIÓN */}
          <div className="space-y-2.5 print:break-inside-avoid">
            <h4 className="text-xs font-black uppercase tracking-wider text-white print:text-slate-950">
              Alternativas al Once Titular ({prediction.alternatives.length})
            </h4>
            {prediction.alternatives.length === 0 ? (
              <p className="text-xs text-slate-400 print:text-slate-600">
                No figuran jugadoras adicionales disponibles en las actas cacheadas de este equipo.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 print:grid-cols-2">
                {prediction.alternatives.slice(0, 10).map((alt) => {
                  const name = formatPredictedPlayerName(alt, showFullNamesActive);
                  return (
                    <div
                      key={alt.playerKey}
                      className="flex items-center justify-between gap-3 bg-slate-950/70 border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs print:bg-slate-50 print:border-slate-300"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-[10px] text-slate-400 print:text-slate-600">
                            #{alt.dorsalMostFrequent}
                          </span>
                          <span className="font-bold text-white print:text-slate-950 truncate">
                            {name}
                          </span>
                          {alt.reliablePositionLabel && (
                            <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 print:bg-cyan-100 print:text-cyan-900 text-[9px] font-black">
                              {alt.reliablePositionLabel} (Acta)
                            </span>
                          )}
                        </div>
                        {onAssignPosition && (
                          <div className="pt-0.5">
                            <PlayerPositionSelect
                              compact
                              showLabelPrefix
                              value={alt.manualPosition}
                              playerLabel={name}
                              onChange={(nextPos) =>
                                onAssignPosition(
                                  { codjugador: alt.codjugador, playerKey: alt.playerKey },
                                  nextPos
                                )
                              }
                            />
                          </div>
                        )}
                        <p className="text-[11px] text-slate-400 print:text-slate-600">
                          Tit. últ. 5: {alt.titularidadesUltimos5}/{alt.actasEnUltimos5} • Part. rec.:{' '}
                          {alt.participacionRecienteCount}/{alt.actasEnUltimos5} • Min:{' '}
                          {alt.minutosDisputados !== null ? `${alt.minutosDisputados}'` : 'N/D'}
                        </p>
                      </div>
                      <div className="flex flex-col items-end gap-1 flex-shrink-0">
                        <span className="font-black text-blue-300 print:text-slate-950">
                          {alt.probabilidadTitularidadPct}%
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded-full border text-[9px] font-black uppercase ${getConfidenceBadgeClasses(
                            alt.confidenceLevel
                          )}`}
                        >
                          {getConfidenceLabel(alt.confidenceLevel)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
};
